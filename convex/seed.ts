import { internalMutation } from "./_generated/server";
import { emitLoanEvent } from "./notifications";

const DAY = 86_400_000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);

/**
 * Demo data for local review:  npx convex run seed:demo
 * Internal, so only someone with deployment access can run it. The demo
 * neighbors cannot sign in; sign in yourself to interact with their tools.
 */
export const demo = internalMutation({
  args: {},
  handler: async (ctx) => {
    if ((await ctx.db.query("tools").first()) !== null) return "Already has data; skipped.";

    const person = (key: string, name: string, trustedLender = false) =>
      ctx.db.insert("users", {
        tokenIdentifier: `demo|${key}`,
        name,
        email: `${key}@demo.lendloop.test`,
        role: "user",
        trustedLender,
      });
    const maya = await person("maya", "Maya Lin", true);
    const omar = await person("omar", "Omar Haddad");
    const june = await person("june", "June Park");

    const tool = (ownerId: typeof maya, name: string, category: "power_tools" | "garden" | "kitchen" | "camping" | "hand_tools", description: string) =>
      ctx.db.insert("tools", { ownerId, name, category, condition: "good", description });
    const drill = await tool(maya, "Cordless drill", "power_tools", "18V with two batteries and a bit set.");
    await tool(maya, "Hedge trimmer", "garden", "Electric, 50 cm blade. Extension cable included.");
    const tent = await tool(omar, "4-person tent", "camping", "Pops up in ten minutes. Bring it back dry, please.");
    await tool(omar, "Stand mixer", "kitchen", "Dough hook, whisk and paddle.");
    await tool(june, "Ladder (3 m)", "hand_tools", "Aluminium, folds flat.");

    // An overdue loan, so the reminder workflow has something to do.
    const overdue = await ctx.db.insert("loans", {
      toolId: drill,
      ownerId: maya,
      borrowerId: june,
      startDate: iso(-7),
      endDate: iso(-2),
      status: "approved",
      decidedAt: Date.now() - 8 * DAY,
    });
    // A fresh request, which triggers the notification workflow.
    const pending = await ctx.db.insert("loans", {
      toolId: tent,
      ownerId: omar,
      borrowerId: maya,
      startDate: iso(3),
      endDate: iso(5),
      note: "Weekend trip to the lake",
      status: "pending",
    });
    await emitLoanEvent(ctx, pending, "request.created");
    return { overdue, pending };
  },
});
