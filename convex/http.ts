import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { httpAction, type ActionCtx } from "./_generated/server";
import { todayUtc } from "./lib/dates";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verify } from "./lib/hmac";

/**
 * Endpoints n8n calls (n8n -> Convex). Every request must carry a valid HMAC
 * signature made with CONVEX_AUTOMATION_SECRET. Unsigned or stale requests get
 * a 401 with no detail, so the endpoint gives nothing away.
 */

const MAX_BODY_BYTES = 16 * 1024;

function json(status: number, data: unknown) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

type Handler = (ctx: ActionCtx, body: Record<string, unknown>) => Promise<Response>;

function signed(handler: Handler) {
  return httpAction(async (ctx, req) => {
    const secret = process.env.CONVEX_AUTOMATION_SECRET;
    if (!secret) {
      console.error("CONVEX_AUTOMATION_SECRET is not set; rejecting automation request");
      return json(503, { error: "automation disabled" });
    }
    const raw = await req.text();
    if (raw.length > MAX_BODY_BYTES) return json(413, { error: "body too large" });

    const result = await verify(secret, raw, req.headers.get(TIMESTAMP_HEADER), req.headers.get(SIGNATURE_HEADER));
    if (!result.ok) {
      console.warn(`automation request rejected: ${result.reason}`);
      return json(401, { error: "unauthorized" });
    }

    let body: unknown;
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      return json(400, { error: "invalid JSON" });
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return json(400, { error: "body must be a JSON object" });
    }
    return handler(ctx, body as Record<string, unknown>);
  });
}

const str = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : undefined);

const http = httpRouter();

http.route({
  path: "/automation/overdue-loans",
  method: "POST",
  handler: signed(async (ctx) => {
    const today = todayUtc();
    const loans = await ctx.runQuery(internal.automation.overdueLoans, { today });
    return json(200, { asOf: today, count: loans.length, loans });
  }),
});

http.route({
  path: "/automation/activity",
  method: "POST",
  handler: signed(async (ctx, b) => {
    const idempotencyKey = str(b.idempotencyKey);
    const loanId = str(b.loanId);
    const kind = b.kind === "notification" || b.kind === "overdue_reminder" ? b.kind : undefined;
    const status = b.status === "sent" || b.status === "failed" ? b.status : undefined;
    const channel = str(b.channel);
    if (!idempotencyKey || !loanId || !kind || !status || !channel) {
      return json(400, { error: "idempotencyKey, loanId, kind, status and channel are required" });
    }
    try {
      const result = await ctx.runMutation(internal.automation.recordActivity, {
        idempotencyKey,
        loanId: loanId as Id<"loans">,
        kind,
        status,
        channel,
        detail: str(b.detail),
      });
      return json(result.ok ? 200 : 422, result);
    } catch {
      // Malformed ids fail argument validation; do not echo internals back.
      return json(400, { error: "invalid loanId" });
    }
  }),
});

http.route({
  path: "/automation/failures",
  method: "POST",
  handler: signed(async (ctx, b) => {
    const executionId = str(b.executionId);
    const workflow = str(b.workflow);
    const message = str(b.message);
    if (!executionId || !workflow || !message) {
      return json(400, { error: "executionId, workflow and message are required" });
    }
    const result = await ctx.runMutation(internal.automation.recordFailure, {
      executionId,
      workflow,
      node: str(b.node),
      message,
    });
    return json(200, result);
  }),
});

export default http;
