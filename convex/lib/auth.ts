import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/**
 * Every authorization decision goes through these helpers. The UI hides
 * buttons for convenience only; these checks are the actual enforcement.
 */

export async function getViewer(ctx: QueryCtx): Promise<Doc<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  return await ctx.db
    .query("users")
    .withIndex("by_token", (q) => q.eq("tokenIdentifier", identity.tokenIdentifier))
    .unique();
}

export async function requireUser(ctx: QueryCtx | MutationCtx): Promise<Doc<"users">> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new ConvexError({ code: "UNAUTHENTICATED", message: "Sign in first." });
  const user = await ctx.db
    .query("users")
    .withIndex("by_token", (q) => q.eq("tokenIdentifier", identity.tokenIdentifier))
    .unique();
  if (!user) throw new ConvexError({ code: "NO_PROFILE", message: "Profile not set up yet. Reload the page." });
  return user;
}

export async function requireAdmin(ctx: QueryCtx | MutationCtx): Promise<Doc<"users">> {
  const user = await requireUser(ctx);
  if (user.role !== "admin") throw new ConvexError({ code: "FORBIDDEN", message: "Admins only." });
  return user;
}

export function forbidden(message = "You can't do that."): never {
  throw new ConvexError({ code: "FORBIDDEN", message });
}

export function notFound(what: string): never {
  throw new ConvexError({ code: "NOT_FOUND", message: `${what} not found.` });
}

export function invalid(message: string): never {
  throw new ConvexError({ code: "INVALID", message });
}

/** First name only: enough to be friendly, no more than the other party needs. */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || "A neighbor";
}
