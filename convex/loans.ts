import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { firstName, forbidden, invalid, notFound, requireAdmin, requireUser } from "./lib/auth";
import { daysBetween, isIsoDate, rangesOverlap, todayUtc } from "./lib/dates";
import { emitLoanEvent } from "./notifications";

const MAX_LOAN_DAYS = 30;

async function openLoansFor(ctx: QueryCtx, toolId: Id<"tools">) {
  return await ctx.db
    .query("loans")
    .withIndex("by_tool", (q) => q.eq("toolId", toolId))
    .filter((q) => q.or(q.eq(q.field("status"), "pending"), q.eq(q.field("status"), "approved")))
    .collect();
}

function clashesWithApproved(loans: Doc<"loans">[], start: string, end: string, ignore?: Id<"loans">) {
  return loans.some(
    (l) => l._id !== ignore && l.status === "approved" && rangesOverlap(l.startDate, l.endDate, start, end),
  );
}

/** Recent automation activity for a loan, newest first ("Reminder sent 2 days ago"). */
async function activityFor(ctx: QueryCtx, loanId: Id<"loans">) {
  const events = await ctx.db
    .query("automationEvents")
    .withIndex("by_loan", (q) => q.eq("loanId", loanId))
    .order("desc")
    .take(5);
  return events.map((e) => ({ kind: e.kind, status: e.status, channel: e.channel, at: e.at }));
}

async function present(ctx: QueryCtx, loan: Doc<"loans">, viewerId: Id<"users">) {
  const [tool, owner, borrower] = await Promise.all([
    ctx.db.get(loan.toolId),
    ctx.db.get(loan.ownerId),
    ctx.db.get(loan.borrowerId),
  ]);
  const today = todayUtc();
  return {
    _id: loan._id,
    _creationTime: loan._creationTime,
    tool: { name: tool?.name ?? "Removed tool", removed: !tool || !!tool.removedAt },
    startDate: loan.startDate,
    endDate: loan.endDate,
    note: loan.note,
    status: loan.status,
    overdue: loan.status === "approved" && loan.endDate < today,
    ownerName: owner ? firstName(owner.name) : "A neighbor",
    borrowerName: borrower ? firstName(borrower.name) : "A neighbor",
    ownerTrusted: owner?.trustedLender ?? false,
    isOwner: loan.ownerId === viewerId,
    isBorrower: loan.borrowerId === viewerId,
    activity: await activityFor(ctx, loan._id),
  };
}

export const request = mutation({
  args: {
    toolId: v.id("tools"),
    startDate: v.string(),
    endDate: v.string(),
    note: v.optional(v.string()),
  },
  handler: async (ctx, { toolId, startDate, endDate, note }) => {
    const user = await requireUser(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool || tool.removedAt) notFound("Tool");
    if (tool.ownerId === user._id) invalid("You can't borrow your own tool.");

    if (!isIsoDate(startDate) || !isIsoDate(endDate)) invalid("Dates must be YYYY-MM-DD.");
    if (startDate < todayUtc()) invalid("The start date is in the past.");
    if (endDate < startDate) invalid("The end date is before the start date.");
    if (daysBetween(startDate, endDate) + 1 > MAX_LOAN_DAYS) invalid(`Loans are limited to ${MAX_LOAN_DAYS} days.`);

    const open = await openLoansFor(ctx, toolId);
    if (open.some((l) => l.borrowerId === user._id)) invalid("You already have an open request for this tool.");
    if (clashesWithApproved(open, startDate, endDate)) invalid("The tool is already lent out for some of those dates.");

    const cleanNote = note?.trim().slice(0, 280) || undefined;
    const loanId = await ctx.db.insert("loans", {
      toolId,
      ownerId: tool.ownerId,
      borrowerId: user._id,
      startDate,
      endDate,
      note: cleanNote,
      status: "pending",
    });
    await emitLoanEvent(ctx, loanId, "request.created");
    return loanId;
  },
});

/** Owner of the tool approves or declines a pending request. */
export const decide = mutation({
  args: { loanId: v.id("loans"), decision: v.union(v.literal("approve"), v.literal("decline")) },
  handler: async (ctx, { loanId, decision }) => {
    const user = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan) notFound("Request");
    if (loan.ownerId !== user._id) forbidden("Only the tool's owner can decide on this request.");
    if (loan.status !== "pending") invalid(`This request is already ${loan.status}.`);

    if (decision === "decline") {
      await ctx.db.patch(loanId, { status: "declined", decidedAt: Date.now() });
      await emitLoanEvent(ctx, loanId, "request.declined");
      return;
    }

    const tool = await ctx.db.get(loan.toolId);
    if (!tool || tool.removedAt) invalid("This listing was removed.");
    const open = await openLoansFor(ctx, loan.toolId);
    if (clashesWithApproved(open, loan.startDate, loan.endDate, loanId)) {
      invalid("Those dates overlap a loan you already approved.");
    }
    await ctx.db.patch(loanId, { status: "approved", decidedAt: Date.now() });
    await emitLoanEvent(ctx, loanId, "request.approved");

    // Other pending requests for the same dates can no longer be met.
    for (const other of open) {
      if (other._id !== loanId && other.status === "pending" && rangesOverlap(other.startDate, other.endDate, loan.startDate, loan.endDate)) {
        await ctx.db.patch(other._id, { status: "declined", decidedAt: Date.now() });
        await emitLoanEvent(ctx, other._id, "request.declined");
      }
    }
  },
});

/** Borrower withdraws their own pending request. */
export const cancel = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const user = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan) notFound("Request");
    if (loan.borrowerId !== user._id) forbidden("Only the borrower can cancel this request.");
    if (loan.status !== "pending") invalid(`This request is already ${loan.status}.`);
    await ctx.db.patch(loanId, { status: "cancelled", decidedAt: Date.now() });
    await emitLoanEvent(ctx, loanId, "request.cancelled");
  },
});

/** The lender confirms they got the tool back. */
export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const user = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan) notFound("Loan");
    if (loan.ownerId !== user._id) forbidden("Only the lender can mark this loan returned.");
    if (loan.status !== "approved") invalid("Only an approved loan can be marked returned.");
    await ctx.db.patch(loanId, { status: "returned", returnedAt: Date.now() });
    await emitLoanEvent(ctx, loanId, "loan.returned");
  },
});

export const myRequests = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", user._id))
      .order("desc")
      .take(100);
    return Promise.all(loans.map((l) => present(ctx, l, user._id)));
  },
});

export const incoming = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_owner", (q) => q.eq("ownerId", user._id))
      .order("desc")
      .take(100);
    return Promise.all(loans.map((l) => present(ctx, l, user._id)));
  },
});

/** Admin: every loan in the system. */
export const all = query({
  args: {},
  handler: async (ctx) => {
    const admin = await requireAdmin(ctx);
    const loans = await ctx.db.query("loans").order("desc").take(200);
    return Promise.all(loans.map((l) => present(ctx, l, admin._id)));
  },
});
