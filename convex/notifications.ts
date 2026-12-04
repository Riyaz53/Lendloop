import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { loanEvent } from "./schema";
import { firstName } from "./lib/auth";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, sign } from "./lib/hmac";

/**
 * Convex -> n8n "request notification" webhook.
 *
 * A mutation records a delivery row and schedules `deliver` in the same
 * transaction, so a notification is never lost if the mutation commits and
 * never sent if it rolls back (a transactional outbox).
 */

type LoanEvent = typeof loanEvent.type;

// Backoff between delivery attempts (ms). After the last one the delivery is
// marked failed and shows up on the admin page.
const RETRY_DELAYS = [5_000, 30_000, 120_000, 600_000];

export async function emitLoanEvent(ctx: MutationCtx, loanId: Id<"loans">, event: LoanEvent) {
  // Each lifecycle event happens at most once per loan, so this id is stable
  // and n8n can use it to drop duplicate deliveries.
  const eventId = `${loanId}:${event}`;
  const existing = await ctx.db
    .query("deliveries")
    .withIndex("by_event", (q) => q.eq("eventId", eventId))
    .unique();
  if (existing) return;
  await ctx.db.insert("deliveries", { eventId, loanId, event, status: "pending", attempts: 0 });
  await ctx.scheduler.runAfter(0, internal.notifications.deliver, { eventId });
}

/** Who should hear about each event. */
function recipientFor(event: LoanEvent): "owner" | "borrower" {
  return event === "request.created" || event === "request.cancelled" ? "owner" : "borrower";
}

/** Builds the minimum payload n8n needs to notify one person. */
export const payload = internalQuery({
  args: { eventId: v.string() },
  handler: async (ctx, { eventId }) => {
    const delivery = await ctx.db
      .query("deliveries")
      .withIndex("by_event", (q) => q.eq("eventId", eventId))
      .unique();
    if (!delivery) return null;
    const loan = await ctx.db.get(delivery.loanId);
    if (!loan) return null;
    const [tool, owner, borrower] = await Promise.all([
      ctx.db.get(loan.toolId),
      ctx.db.get(loan.ownerId),
      ctx.db.get(loan.borrowerId),
    ]);
    if (!tool || !owner || !borrower) return null;

    const to = recipientFor(delivery.event) === "owner" ? owner : borrower;
    const other = to === owner ? borrower : owner;
    return {
      delivery: { status: delivery.status, attempts: delivery.attempts },
      body: {
        eventId,
        event: delivery.event,
        occurredAt: new Date(delivery._creationTime).toISOString(),
        loanId: loan._id,
        recipient: { firstName: firstName(to.name), email: to.email ?? null },
        counterpartyFirstName: firstName(other.name),
        tool: { name: tool.name },
        dates: { start: loan.startDate, end: loan.endDate },
      },
    };
  },
});

export const recordAttempt = internalMutation({
  args: {
    eventId: v.string(),
    ok: v.boolean(),
    error: v.optional(v.string()),
  },
  handler: async (ctx, { eventId, ok, error }) => {
    const delivery = await ctx.db
      .query("deliveries")
      .withIndex("by_event", (q) => q.eq("eventId", eventId))
      .unique();
    if (!delivery || delivery.status !== "pending") return { retryInMs: null };
    const attempts = delivery.attempts + 1;
    if (ok) {
      await ctx.db.patch(delivery._id, { status: "delivered", attempts, deliveredAt: Date.now(), lastError: undefined });
      return { retryInMs: null };
    }
    const retryInMs = RETRY_DELAYS[attempts - 1] ?? null;
    await ctx.db.patch(delivery._id, {
      attempts,
      lastError: error?.slice(0, 300),
      status: retryInMs === null ? "failed" : "pending",
    });
    if (retryInMs !== null) {
      await ctx.scheduler.runAfter(retryInMs, internal.notifications.deliver, { eventId });
    }
    return { retryInMs };
  },
});

export const deliver = internalAction({
  args: { eventId: v.string() },
  handler: async (ctx, { eventId }) => {
    const data = await ctx.runQuery(internal.notifications.payload, { eventId });
    if (!data || data.delivery.status !== "pending") return;

    const url = process.env.N8N_REQUEST_WEBHOOK_URL;
    const secret = process.env.N8N_WEBHOOK_SECRET;
    if (!url || !secret) {
      await ctx.runMutation(internal.notifications.recordAttempt, {
        eventId,
        ok: false,
        error: "N8N_REQUEST_WEBHOOK_URL or N8N_WEBHOOK_SECRET is not set",
      });
      return;
    }

    const body = JSON.stringify(data.body);
    const { timestamp, signature } = await sign(secret, body);
    let ok = false;
    let error: string | undefined;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [TIMESTAMP_HEADER]: timestamp,
          [SIGNATURE_HEADER]: signature,
          "Idempotency-Key": eventId,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      ok = res.ok;
      if (!ok) error = `n8n responded ${res.status}`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    await ctx.runMutation(internal.notifications.recordAttempt, { eventId, ok, error });
  },
});
