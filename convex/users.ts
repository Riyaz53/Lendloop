import { v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import { getViewer, notFound } from "./lib/auth";

/**
 * Create or refresh the caller's profile from their verified Clerk token.
 * Name and email come from the JWT, never from client arguments, so a user
 * cannot make notifications go to someone else's address.
 */
export const store = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    const name = identity.name ?? identity.givenName ?? identity.nickname ?? "Neighbor";
    const email = identity.emailVerified === false ? undefined : identity.email;

    const existing = await ctx.db
      .query("users")
      .withIndex("by_token", (q) => q.eq("tokenIdentifier", identity.tokenIdentifier))
      .unique();
    if (existing) {
      if (existing.name !== name || existing.email !== email) {
        await ctx.db.patch(existing._id, { name, email });
      }
      return existing._id;
    }
    // Everyone starts as a plain user. Admin is granted out of band (see setRole).
    return await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier,
      name,
      email,
      role: "user",
      trustedLender: false,
    });
  },
});

export const me = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await getViewer(ctx);
    if (!viewer) return null;
    return { _id: viewer._id, name: viewer.name, role: viewer.role, trustedLender: viewer.trustedLender };
  },
});

/**
 * Internal only: not callable from a browser. Run from the CLI to bootstrap
 * the first admin:  npx convex run users:setRole '{"email":"you@x.com","role":"admin"}'
 */
export const setRole = internalMutation({
  args: { email: v.string(), role: v.union(v.literal("admin"), v.literal("user")) },
  handler: async (ctx, { email, role }) => {
    const users = await ctx.db.query("users").collect();
    const user = users.find((u) => u.email?.toLowerCase() === email.toLowerCase());
    if (!user) notFound("User with that email (they must sign in once first)");
    await ctx.db.patch(user._id, { role });
    return { userId: user._id, role };
  },
});
