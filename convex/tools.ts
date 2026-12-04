import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { category, condition } from "./schema";
import { firstName, forbidden, getViewer, invalid, notFound, requireUser } from "./lib/auth";
import { todayUtc } from "./lib/dates";
import { emitLoanEvent } from "./notifications";

type Availability = { state: "available" } | { state: "on_loan"; until: string } | { state: "booked"; from: string };

async function availability(ctx: QueryCtx, toolId: Id<"tools">, today: string): Promise<Availability> {
  const approved = await ctx.db
    .query("loans")
    .withIndex("by_tool", (q) => q.eq("toolId", toolId))
    .filter((q) => q.eq(q.field("status"), "approved"))
    .collect();
  const current = approved.find((l) => l.startDate <= today);
  if (current) return { state: "on_loan", until: current.endDate };
  const next = approved.sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
  if (next) return { state: "booked", from: next.startDate };
  return { state: "available" };
}

function cleanText(value: string, field: string, min: number, max: number): string {
  const s = value.trim().replace(/\s+/g, " ");
  if (s.length < min || s.length > max) invalid(`${field} must be ${min}-${max} characters.`);
  return s;
}

const toolFields = {
  name: v.string(),
  category,
  condition,
  description: v.string(),
};

function validate(args: { name: string; description: string }) {
  return {
    name: cleanText(args.name, "Name", 2, 60),
    description: cleanText(args.description, "Description", 0, 400),
  };
}

/** Public, unauthenticated: name and category only. No owner, no description. */
export const listPublic = query({
  args: {},
  handler: async (ctx) => {
    const today = todayUtc();
    const tools = await ctx.db
      .query("tools")
      .filter((q) => q.eq(q.field("removedAt"), undefined))
      .order("desc")
      .take(200);
    const out: { _id: Id<"tools">; name: string; category: Doc<"tools">["category"] }[] = [];
    for (const t of tools) {
      if ((await availability(ctx, t._id, today)).state !== "on_loan") {
        out.push({ _id: t._id, name: t.name, category: t.category });
      }
    }
    return out;
  },
});

/** Signed-in board: every listing with availability, filterable by category. */
export const list = query({
  args: { category: v.optional(category) },
  handler: async (ctx, args) => {
    const viewer = await requireUser(ctx);
    const today = todayUtc();
    const base = args.category
      ? ctx.db.query("tools").withIndex("by_category", (q) => q.eq("category", args.category!))
      : ctx.db.query("tools");
    const tools = await base.filter((q) => q.eq(q.field("removedAt"), undefined)).order("desc").take(200);

    return Promise.all(
      tools.map(async (t) => {
        const owner = await ctx.db.get(t.ownerId);
        const myOpenRequest = await ctx.db
          .query("loans")
          .withIndex("by_tool", (q) => q.eq("toolId", t._id))
          .filter((q) =>
            q.and(
              q.eq(q.field("borrowerId"), viewer._id),
              q.or(q.eq(q.field("status"), "pending"), q.eq(q.field("status"), "approved")),
            ),
          )
          .first();
        return {
          _id: t._id,
          name: t.name,
          category: t.category,
          condition: t.condition,
          description: t.description,
          isMine: t.ownerId === viewer._id,
          owner: { name: owner ? firstName(owner.name) : "A neighbor", trusted: owner?.trustedLender ?? false },
          availability: await availability(ctx, t._id, today),
          myOpenRequest: myOpenRequest ? { status: myOpenRequest.status } : null,
        };
      }),
    );
  },
});

export const mine = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await getViewer(ctx);
    if (!viewer) return [];
    const today = todayUtc();
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_owner", (q) => q.eq("ownerId", viewer._id))
      .filter((q) => q.eq(q.field("removedAt"), undefined))
      .order("desc")
      .collect();
    return Promise.all(
      tools.map(async (t) => {
        const pending = await ctx.db
          .query("loans")
          .withIndex("by_tool", (q) => q.eq("toolId", t._id))
          .filter((q) => q.eq(q.field("status"), "pending"))
          .collect();
        return {
          _id: t._id,
          name: t.name,
          category: t.category,
          condition: t.condition,
          description: t.description,
          availability: await availability(ctx, t._id, today),
          pendingRequests: pending.length,
        };
      }),
    );
  },
});

export const create = mutation({
  args: toolFields,
  handler: async (ctx, args) => {
    const user = await requireUser(ctx);
    const clean = validate(args);
    return await ctx.db.insert("tools", {
      ownerId: user._id,
      category: args.category,
      condition: args.condition,
      ...clean,
    });
  },
});

export const update = mutation({
  args: { toolId: v.id("tools"), ...toolFields },
  handler: async (ctx, { toolId, ...args }) => {
    const user = await requireUser(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool || tool.removedAt) notFound("Tool");
    // Admins can remove listings, but only the owner edits them.
    if (tool.ownerId !== user._id) forbidden("Only the owner can edit this listing.");
    await ctx.db.patch(toolId, { category: args.category, condition: args.condition, ...validate(args) });
  },
});

/** Owner deletes their own listing; admin can remove any listing. */
export const remove = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, { toolId }) => {
    const user = await requireUser(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool || tool.removedAt) notFound("Tool");
    const isOwner = tool.ownerId === user._id;
    if (!isOwner && user.role !== "admin") forbidden("Only the owner or an admin can remove this listing.");

    const loans = await ctx.db
      .query("loans")
      .withIndex("by_tool", (q) => q.eq("toolId", toolId))
      .collect();
    if (isOwner && user.role !== "admin" && loans.some((l) => l.status === "approved")) {
      invalid("This tool has an approved loan. Mark it returned before deleting the listing.");
    }

    // Close out open requests so borrowers are not left waiting.
    for (const loan of loans.filter((l) => l.status === "pending")) {
      await ctx.db.patch(loan._id, { status: "declined", decidedAt: Date.now() });
      await emitLoanEvent(ctx, loan._id, "request.declined");
    }
    await ctx.db.patch(toolId, { removedAt: Date.now(), removedBy: user._id });
  },
});
