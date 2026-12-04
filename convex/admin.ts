import { v } from "convex/values";
import { internal } from "./_generated/api";
import { mutation, query } from "./_generated/server";
import { invalid, notFound, requireAdmin } from "./lib/auth";

export const users = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const users = await ctx.db.query("users").take(500);
    return Promise.all(
      users.map(async (u) => {
        const listings = await ctx.db
          .query("tools")
          .withIndex("by_owner", (q) => q.eq("ownerId", u._id))
          .filter((q) => q.eq(q.field("removedAt"), undefined))
          .collect();
        return { _id: u._id, name: u.name, role: u.role, trustedLender: u.trustedLender, listings: listings.length };
      }),
    );
  },
});

export const setTrusted = mutation({
  args: { userId: v.id("users"), trusted: v.boolean() },
  handler: async (ctx, { userId, trusted }) => {
    await requireAdmin(ctx);
    const user = await ctx.db.get(userId);
    if (!user) notFound("User");
    await ctx.db.patch(userId, { trustedLender: trusted });
  },
});

/** Everything that went wrong in automation, so nothing fails silently. */
export const automationHealth = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const failedDeliveries = await ctx.db
      .query("deliveries")
      .withIndex("by_status", (q) => q.eq("status", "failed"))
      .order("desc")
      .take(20);
    const pendingDeliveries = await ctx.db
      .query("deliveries")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .take(50);
    const n8nFailures = await ctx.db.query("automationFailures").order("desc").take(20);
    return {
      pendingCount: pendingDeliveries.length,
      failedDeliveries: failedDeliveries.map((d) => ({
        _id: d._id,
        event: d.event,
        attempts: d.attempts,
        lastError: d.lastError,
        at: d._creationTime,
      })),
      n8nFailures: n8nFailures.map((f) => ({
        _id: f._id,
        workflow: f.workflow,
        node: f.node,
        message: f.message,
        at: f.at,
      })),
    };
  },
});

/** Admin retries a delivery that exhausted its automatic retries. */
export const retryDelivery = mutation({
  args: { deliveryId: v.id("deliveries") },
  handler: async (ctx, { deliveryId }) => {
    await requireAdmin(ctx);
    const d = await ctx.db.get(deliveryId);
    if (!d) notFound("Delivery");
    if (d.status !== "failed") invalid("Only failed deliveries can be retried.");
    await ctx.db.patch(deliveryId, { status: "pending", attempts: 0, lastError: undefined });
    await ctx.scheduler.runAfter(0, internal.notifications.deliver, { eventId: d.eventId });
  },
});
