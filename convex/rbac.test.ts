/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { sign, verify } from "./lib/hmac";

const modules = import.meta.glob("./**/*.ts");

const DAY = 86_400_000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);

async function setup() {
  const t = convexTest(schema, modules);
  const as = (subject: string, name: string) =>
    t.withIdentity({ subject, issuer: "https://clerk.test", name, email: `${subject}@example.com`, emailVerified: true });
  const alice = as("alice", "Alice Lender");
  const bob = as("bob", "Bob Borrower");
  const carol = as("carol", "Carol Other");
  const admin = as("admin", "Ada Admin");
  for (const u of [alice, bob, carol, admin]) await u.mutation(api.users.store, {});
  await t.mutation(internal.users.setRole, { email: "admin@example.com", role: "admin" });

  const drill = await alice.mutation(api.tools.create, {
    name: "Cordless drill",
    category: "power_tools",
    condition: "good",
    description: "18V, two batteries",
  });
  return { t, alice, bob, carol, admin, drill };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("public data", () => {
  test("public list exposes name and category only", async () => {
    const { t } = await setup();
    const list = await t.query(api.tools.listPublic, {});
    expect(list).toHaveLength(1);
    expect(Object.keys(list[0]).sort()).toEqual(["_id", "category", "name"]);
  });

  test("signed-out callers cannot create or list the full board", async () => {
    const { t } = await setup();
    await expect(
      t.mutation(api.tools.create, { name: "Saw", category: "hand_tools", condition: "good", description: "" }),
    ).rejects.toThrow(/Sign in/);
    await expect(t.query(api.tools.list, {})).rejects.toThrow(/Sign in/);
  });

  test("new users start as plain users; role is not client-settable", async () => {
    const { bob } = await setup();
    expect((await bob.query(api.users.me, {}))?.role).toBe("user");
  });
});

describe("listings", () => {
  test("only the owner can edit; another user cannot edit or delete", async () => {
    const { carol, alice, drill } = await setup();
    const edit = { toolId: drill, name: "Mine now", category: "garden", condition: "worn", description: "" } as const;
    await expect(carol.mutation(api.tools.update, edit)).rejects.toThrow(/Only the owner/);
    await expect(carol.mutation(api.tools.remove, { toolId: drill })).rejects.toThrow(/owner or an admin/);
    await alice.mutation(api.tools.update, edit);
  });

  test("admin can remove any listing but cannot edit it", async () => {
    const { admin, drill, t } = await setup();
    await expect(
      admin.mutation(api.tools.update, { toolId: drill, name: "x1", category: "garden", condition: "worn", description: "" }),
    ).rejects.toThrow(/Only the owner/);
    await admin.mutation(api.tools.remove, { toolId: drill });
    expect(await t.query(api.tools.listPublic, {})).toHaveLength(0);
  });
});

describe("borrowing", () => {
  test("only the tool owner can approve; borrower and third parties cannot", async () => {
    const { alice, bob, carol, drill } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId: drill, startDate: iso(1), endDate: iso(3) });
    for (const who of [bob, carol]) {
      await expect(who.mutation(api.loans.decide, { loanId, decision: "approve" })).rejects.toThrow(/Only the tool's owner/);
    }
    await alice.mutation(api.loans.decide, { loanId, decision: "approve" });
  });

  test("only the lender marks returned; only the borrower cancels", async () => {
    const { alice, bob, carol, drill } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId: drill, startDate: iso(0), endDate: iso(2) });
    await expect(alice.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/Only the borrower/);
    await alice.mutation(api.loans.decide, { loanId, decision: "approve" });
    await expect(bob.mutation(api.loans.markReturned, { loanId })).rejects.toThrow(/Only the lender/);
    await expect(carol.mutation(api.loans.markReturned, { loanId })).rejects.toThrow(/Only the lender/);
    await alice.mutation(api.loans.markReturned, { loanId });
  });

  test("cannot borrow your own tool, past dates, or overlapping approved dates", async () => {
    const { alice, bob, carol, drill } = await setup();
    await expect(alice.mutation(api.loans.request, { toolId: drill, startDate: iso(1), endDate: iso(2) })).rejects.toThrow(/own tool/);
    await expect(bob.mutation(api.loans.request, { toolId: drill, startDate: iso(-2), endDate: iso(1) })).rejects.toThrow(/past/);
    const first = await bob.mutation(api.loans.request, { toolId: drill, startDate: iso(1), endDate: iso(5) });
    await alice.mutation(api.loans.decide, { loanId: first, decision: "approve" });
    await expect(carol.mutation(api.loans.request, { toolId: drill, startDate: iso(4), endDate: iso(6) })).rejects.toThrow(/already lent/);
  });

  test("users only see their own requests", async () => {
    const { bob, carol, drill } = await setup();
    await bob.mutation(api.loans.request, { toolId: drill, startDate: iso(1), endDate: iso(2) });
    expect(await bob.query(api.loans.myRequests, {})).toHaveLength(1);
    expect(await carol.query(api.loans.myRequests, {})).toHaveLength(0);
    expect(await carol.query(api.loans.incoming, {})).toHaveLength(0);
  });
});

describe("admin-only functions", () => {
  test("non-admins are refused", async () => {
    const { bob } = await setup();
    await expect(bob.query(api.loans.all, {})).rejects.toThrow(/Admins only/);
    await expect(bob.query(api.admin.users, {})).rejects.toThrow(/Admins only/);
    const me = await bob.query(api.users.me, {});
    await expect(bob.mutation(api.admin.setTrusted, { userId: me!._id, trusted: true })).rejects.toThrow(/Admins only/);
  });

  test("admin can mark a Trusted Lender and see all loans", async () => {
    const { admin, alice, bob, drill } = await setup();
    await bob.mutation(api.loans.request, { toolId: drill, startDate: iso(1), endDate: iso(2) });
    const aliceId = (await alice.query(api.users.me, {}))!._id;
    await admin.mutation(api.admin.setTrusted, { userId: aliceId, trusted: true });
    expect((await alice.query(api.users.me, {}))?.trustedLender).toBe(true);
    expect(await admin.query(api.loans.all, {})).toHaveLength(1);
  });
});

describe("automation", () => {
  async function overdueLoan() {
    const s = await setup();
    const loanId = await s.bob.mutation(api.loans.request, { toolId: s.drill, startDate: iso(0), endDate: iso(1) });
    await s.alice.mutation(api.loans.decide, { loanId, decision: "approve" });
    // Pretend the loan ended three days ago.
    await s.t.run(async (ctx) => ctx.db.patch(loanId, { startDate: iso(-6), endDate: iso(-3) }));
    return { ...s, loanId };
  }

  test("each lifecycle event queues exactly one webhook delivery", async () => {
    const { t, alice, bob, drill } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId: drill, startDate: iso(1), endDate: iso(2) });
    await alice.mutation(api.loans.decide, { loanId, decision: "approve" });
    const deliveries = await t.run((ctx) => ctx.db.query("deliveries").collect());
    expect(deliveries.map((d) => d.event).sort()).toEqual(["request.approved", "request.created"]);
  });

  test("webhook payload is minimal: first names, recipient email, tool name, dates", async () => {
    const { t, bob, drill } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId: drill, startDate: iso(1), endDate: iso(2), note: "private note" });
    const p = await t.query(internal.notifications.payload, { eventId: `${loanId}:request.created` });
    expect(p!.body.recipient).toEqual({ firstName: "Alice", email: "alice@example.com" });
    expect(p!.body.counterpartyFirstName).toBe("Bob");
    expect(JSON.stringify(p!.body)).not.toMatch(/private note|Borrower|bob@example/);
  });

  test("overdue endpoint lists the loan until a reminder is recorded, then skips it", async () => {
    const { t, loanId } = await overdueLoan();
    const today = iso(0);
    const first = await t.query(internal.automation.overdueLoans, { today });
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ loanId, daysOverdue: 3, borrower: { firstName: "Bob" } });

    const write = {
      idempotencyKey: first[0].reminderKey,
      loanId,
      kind: "overdue_reminder" as const,
      status: "sent" as const,
      channel: "mock",
    };
    expect(await t.mutation(internal.automation.recordActivity, write)).toMatchObject({ duplicate: false });
    expect(await t.mutation(internal.automation.recordActivity, write)).toMatchObject({ duplicate: true });
    const rows = await t.run((ctx) => ctx.db.query("automationEvents").collect());
    expect(rows).toHaveLength(1);
    expect(await t.query(internal.automation.overdueLoans, { today })).toHaveLength(0);
  });

  test("write-back rejects keys that don't belong to the loan", async () => {
    const { t, loanId } = await overdueLoan();
    const res = await t.mutation(internal.automation.recordActivity, {
      idempotencyKey: "overdue:someone-else:2026-01-01",
      loanId,
      kind: "overdue_reminder",
      status: "sent",
      channel: "mock",
    });
    expect(res.ok).toBe(false);
  });

  test("HTTP endpoints reject unsigned, tampered and stale requests", async () => {
    const { t } = await setup();
    vi.stubEnv("CONVEX_AUTOMATION_SECRET", "test-secret");
    const body = "{}";
    const post = (headers: Record<string, string>, b = body) =>
      t.fetch("/automation/overdue-loans", { method: "POST", headers, body: b });

    expect((await post({})).status).toBe(401);
    const good = await sign("test-secret", body);
    const h = (s: { timestamp: string; signature: string }) => ({
      "X-LendLoop-Timestamp": s.timestamp,
      "X-LendLoop-Signature": s.signature,
    });
    expect((await post(h(good), '{"x":1}')).status).toBe(401);
    expect((await post(h(await sign("wrong-secret", body)))).status).toBe(401);
    const stale = await sign("test-secret", body, Math.floor(Date.now() / 1000) - 3600);
    expect((await post(h(stale))).status).toBe(401);
    const ok = await post(h(good));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ count: 0 });
  });
});

describe("hmac", () => {
  test("verify accepts a fresh signature and rejects changes", async () => {
    const s = await sign("k", "body");
    expect(await verify("k", "body", s.timestamp, s.signature)).toEqual({ ok: true });
    expect((await verify("k", "body!", s.timestamp, s.signature)).ok).toBe(false);
    expect((await verify("k", "body", null, s.signature)).ok).toBe(false);
  });
});
