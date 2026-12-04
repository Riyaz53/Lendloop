import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { firstName } from "./lib/auth";
import { daysBetween } from "./lib/dates";

/** Reminder key: one reminder per loan per day, whatever n8n retries. */
export function reminderKey(loanId: string, day: string) {
  return `overdue:${loanId}:${day}`;
}

/**
 * Approved loans past their end date that have not had a reminder sent today.
 * Returns only what a reminder needs: borrower first name and email, tool name
 * and dates. No owner details, no notes.
 */
export const overdueLoans = internalQuery({
  args: { today: v.string() },
  handler: async (ctx, { today }) => {
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_status_end", (q) => q.eq("status", "approved").lt("endDate", today))
      .take(500);

    const out = [];
    for (const loan of loans) {
      const key = reminderKey(loan._id, today);
      const already = await ctx.db
        .query("automationEvents")
        .withIndex("by_key", (q) => q.eq("idempotencyKey", key))
        .unique();
      if (already?.status === "sent") continue;
      const [borrower, tool] = await Promise.all([ctx.db.get(loan.borrowerId), ctx.db.get(loan.toolId)]);
      if (!borrower) continue;
      out.push({
        loanId: loan._id,
        reminderKey: key,
        borrower: { firstName: firstName(borrower.name), email: borrower.email ?? null },
        tool: { name: tool?.name ?? "a borrowed tool" },
        endDate: loan.endDate,
        daysOverdue: daysBetween(loan.endDate, today),
      });
    }
    return out;
  },
});

/**
 * Idempotent write-back from n8n. The same idempotencyKey always maps to one
 * row: a retry of a "sent" write is a no-op; a "sent" after a "failed"
 * upgrades the row. Keys must belong to the loan they claim to describe.
 */
export const recordActivity = internalMutation({
  args: {
    idempotencyKey: v.string(),
    loanId: v.id("loans"),
    kind: v.union(v.literal("notification"), v.literal("overdue_reminder")),
    status: v.union(v.literal("sent"), v.literal("failed")),
    channel: v.string(),
    detail: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const loan = await ctx.db.get(args.loanId);
    if (!loan) return { ok: false as const, error: "unknown loan" };

    const prefix = args.kind === "overdue_reminder" ? `overdue:${args.loanId}:` : `notify:${args.loanId}:`;
    if (!args.idempotencyKey.startsWith(prefix) || args.idempotencyKey.length > 120) {
      return { ok: false as const, error: "idempotencyKey does not match loan/kind" };
    }

    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_key", (q) => q.eq("idempotencyKey", args.idempotencyKey))
      .unique();
    const row = {
      ...args,
      channel: args.channel.slice(0, 40),
      detail: args.detail?.slice(0, 300),
      at: Date.now(),
    };
    if (!existing) {
      await ctx.db.insert("automationEvents", row);
      return { ok: true as const, duplicate: false };
    }
    if (existing.status === "failed" && args.status === "sent") {
      await ctx.db.patch(existing._id, row);
      return { ok: true as const, duplicate: false };
    }
    return { ok: true as const, duplicate: true };
  },
});

/** Called by the n8n error workflow. One row per failed execution. */
export const recordFailure = internalMutation({
  args: {
    executionId: v.string(),
    workflow: v.string(),
    node: v.optional(v.string()),
    message: v.string(),
  },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("automationFailures")
      .withIndex("by_execution", (q) => q.eq("executionId", args.executionId))
      .unique();
    if (existing) return { ok: true, duplicate: true };
    await ctx.db.insert("automationFailures", {
      executionId: args.executionId.slice(0, 64),
      workflow: args.workflow.slice(0, 120),
      node: args.node?.slice(0, 120),
      message: args.message.slice(0, 500),
      at: Date.now(),
    });
    return { ok: true, duplicate: false };
  },
});
