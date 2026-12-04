# LendLoop

**Borrow what you need. Lend what you don't.**

A neighborhood tool-lending board. Neighbors list tools, request to borrow them for a date range, and approve, decline and close out loans. n8n handles the notifications and the daily overdue reminders.

Stack: Next.js 16 (App Router) · Clerk · Convex · n8n 3.4 (Docker) · TypeScript · Tailwind.

---

## Contents

1. [Quick start](#quick-start)
2. [Environment variables](#environment-variables)
3. [Architecture](#architecture)
4. [Roles and access control](#roles-and-access-control)
5. [Automation design (n8n)](#automation-design-n8n)
6. [Security and data-minimization decisions](#security-and-data-minimization-decisions)
7. [Testing](#testing)
8. [What I would change for production](#what-i-would-change-for-production)

---

## Quick start

Prerequisites: Node 20+ (tested on 24), Docker Desktop, a free Clerk account. A Convex account is optional: local dev can run an anonymous local backend.

### 1. App and Convex

```bash
npm install
cp .env.example .env.local          # then add the two Clerk keys
npx convex dev                       # creates the deployment and writes the Convex URLs to .env.local
```

To run without a Convex account, use `CONVEX_AGENT_MODE=anonymous npx convex dev`. It starts a local backend on ports 3210/3211.

### 2. Clerk

1. In the Clerk dashboard, create an application.
2. Copy the publishable and secret keys into `.env.local`.
3. Go to **Integrations → Convex → Activate** and copy the **Frontend API URL**.
4. Give Convex the name and email claims it needs (a profile name and an address for notifications). Either add them to the session token (**Sessions → Customize session token**) or create a JWT template named `convex` with:
   ```json
   { "name": "{{user.full_name}}", "email": "{{user.primary_email_address}}", "email_verified": "{{user.email_verified}}" }
   ```

### 3. Secrets shared by Convex and n8n

```bash
# generate three random values
node -e "for (const n of ['N8N_ENCRYPTION_KEY','N8N_WEBHOOK_SECRET','CONVEX_AUTOMATION_SECRET']) console.log(n+'='+require('crypto').randomBytes(32).toString('hex'))"

cp n8n/.env.example n8n/.env        # paste the three values in

npx convex env set CLERK_JWT_ISSUER_DOMAIN https://<your-app>.clerk.accounts.dev
npx convex env set N8N_REQUEST_WEBHOOK_URL http://localhost:5678/webhook/lendloop-request-event
npx convex env set N8N_WEBHOOK_SECRET <same value as n8n/.env>
npx convex env set CONVEX_AUTOMATION_SECRET <same value as n8n/.env>
```

### 4. n8n

```bash
docker compose up -d
# import and publish the workflows (MSYS_NO_PATHCONV=1 stops Git Bash on Windows from rewriting /workflows)
MSYS_NO_PATHCONV=1 docker compose exec n8n n8n import:workflow --separate --input=/workflows
for id in LendLoopErrorWf1 LendLoopNotifyWf1 LendLoopRemindWf1; do
  MSYS_NO_PATHCONV=1 docker compose exec n8n n8n publish:workflow --id=$id
done
docker compose restart n8n
```

The n8n editor is at http://localhost:5678. The first visit asks you to create an owner account.

### 5. Run

```bash
npm run dev                          # http://localhost:3000
npx convex run seed:demo             # optional: demo neighbors, tools, an overdue loan and a pending request
```

**Make yourself admin:** sign in once, then run:
```bash
npx convex run users:setRole '{"email":"you@example.com","role":"admin"}'
```

**Run the overdue job now** instead of waiting for 09:00: open the workflow in n8n and click *Execute workflow*. From the CLI (it needs spare ports while the server is running):
```bash
docker compose exec -e N8N_RUNNERS_BROKER_PORT=5690 -e N8N_PORT=5699 n8n n8n execute --id=LendLoopRemindWf1
```

---

## Environment variables

| Where | Name | Purpose |
|---|---|---|
| `.env.local` (Next.js) | `NEXT_PUBLIC_CONVEX_URL`, `CONVEX_DEPLOYMENT`, `NEXT_PUBLIC_CONVEX_SITE_URL` | Written by `npx convex dev` |
| | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Clerk keys |
| Convex deployment env | `CLERK_JWT_ISSUER_DOMAIN` | Issuer Convex trusts for Clerk JWTs (`convex/auth.config.ts`) |
| | `N8N_REQUEST_WEBHOOK_URL` | Where Convex posts request events |
| | `N8N_WEBHOOK_SECRET` | Convex signs outgoing webhooks with it |
| | `CONVEX_AUTOMATION_SECRET` | Convex checks n8n's calls with it |
| `n8n/.env` (container) | `N8N_ENCRYPTION_KEY` | Encrypts credentials stored in n8n |
| | `N8N_WEBHOOK_SECRET` | n8n verifies Convex's webhooks |
| | `CONVEX_AUTOMATION_SECRET` | n8n signs its calls to Convex |
| | `LENDLOOP_CONVEX_SITE_URL` | Convex HTTP actions URL as seen from the container |

There are two secrets, one for each direction. If one leaks, it only lets an attacker forge traffic one way, and each can be rotated on its own. Every real value lives in a gitignored file or in the Convex deployment. The workflow JSON reads them through `$env` and contains no secrets.

---

## Architecture

```
            ┌───────────── Browser (Next.js App Router) ─────────────┐
            │  /            public list (name + category only)       │
            │  /board /listings /requests /incoming /admin           │
            └──────┬──────────────────────────────┬──────────────────┘
          Clerk session                     Convex client (JWT from Clerk)
                   │                              │
             ┌─────▼─────┐              ┌─────────▼──────────────────────────┐
             │   Clerk   │──JWT issuer─▶│ Convex                             │
             └───────────┘              │  queries/mutations: authz enforced │
                                        │  tables: users tools loans         │
                                        │          deliveries automationEvents│
                                        │          automationFailures        │
                                        │  scheduler → notifications.deliver │
                                        │  http.ts  /automation/*  (HMAC)    │
                                        └───┬───────────────────────────▲────┘
               signed POST (outbox + retry) │                           │ signed POST / write-backs
                                            ▼                           │
                                  ┌─────────────────────────────────────┴───┐
                                  │ n8n (Docker, 127.0.0.1:5678)            │
                                  │ 1 Request notification  (webhook)       │
                                  │ 2 Overdue reminders     (daily 09:00)   │
                                  │ 3 Error handler         (error trigger) │
                                  └─────────────────────────────────────────┘
```

**Code map**

| Path | What it does |
|---|---|
| `convex/schema.ts` | Tables and indexes |
| `convex/lib/auth.ts` | `requireUser`, `requireAdmin`: every authorization decision goes through here |
| `convex/tools.ts`, `convex/loans.ts`, `convex/admin.ts`, `convex/users.ts` | Public API with ownership and role checks |
| `convex/notifications.ts` | Outbox, the signed webhook to n8n, retry with backoff |
| `convex/http.ts`, `convex/automation.ts` | Signed endpoints n8n calls; idempotent write-backs |
| `convex/lib/hmac.ts` | Signing and verification (Web Crypto, constant-time compare) |
| `convex/rbac.test.ts` | 17 tests covering access control, data minimization, idempotency and signatures |
| `src/app/page.tsx` | Public landing page |
| `src/app/(app)/*` | Signed-in views |
| `src/proxy.ts`, `src/app/(app)/layout.tsx` | Clerk middleware; the layout redirects signed-out users (UX only: the real checks are in Convex) |
| `n8n/workflows/*.json` | Exported workflows |

**The loan lifecycle**

A request and a loan share one table and one lifecycle:
`pending → approved → returned`, or `pending → declined | cancelled`.
Approving a loan checks for overlaps with loans already approved, then declines other pending requests for the same dates. Availability is computed, not stored, so it can never drift out of sync.

---

## Roles and access control

**Enforcement lives in Convex functions.** The UI only hides buttons. The tests call the functions directly as other users to prove the rules hold.

| Action | `user` | `admin` |
|---|---|---|
| See public list (name, category) | ✓ (even signed out) | ✓ |
| See board, request to borrow | ✓ | ✓ |
| Create a listing | ✓ | ✓ |
| Edit a listing | own only | own only (admins remove, they don't rewrite) |
| Delete or remove a listing | own only | any |
| Approve / decline, mark returned | requests on own tools only | requests on own tools only |
| Cancel a request | own requests only | own requests only |
| View all loans, mark Trusted Lender, automation health | ✗ | ✓ |

Design choices:

- **The role is stored in Convex, not taken from the client.** Everyone starts as `user`. Admin is granted only by the internal mutation `users:setRole`, which can run only from the CLI or dashboard by someone with deployment access. No public function can change a role.
- **Identity comes from the verified Clerk JWT.** `users.store` reads name and email from the token, never from arguments. Otherwise a user could point notifications at someone else's address. Emails marked unverified are not stored.
- **Least privilege for admins.** Admins can remove any listing but cannot edit other people's listings or approve their loans. Moderation is not impersonation.
- **Errors are typed** (`ConvexError` with `UNAUTHENTICATED` / `FORBIDDEN` / `NOT_FOUND` / `INVALID` codes) and carry a readable message the UI shows.

---

## Automation design (n8n)

### 1. Request notification (`01-request-notification.json`)

```
Convex mutation ─┬─ writes loan change
                 └─ inserts `deliveries` row + schedules deliver()      ← same transaction (outbox)
deliver() ── HMAC-signed POST ──▶ n8n Webhook (raw body)
                                   ├─ Verify signature ── invalid ─▶ 401
                                   └─ valid ─▶ 202 ─▶ Skip already-handled eventIds
                                                     ─▶ Send notification (mock)
                                                     ─▶ Sign write-back ─▶ POST /automation/activity
```

- **Triggers:** request created → owner. Approved, declined, returned → borrower. Cancelled → owner.
- **Outbox:** the delivery row and the scheduled send commit atomically with the loan change. A notification is never lost if the mutation succeeds, and never sent if it rolls back.
- **Retries:**
  - Convex retries a failed delivery with backoff (5 s, 30 s, 2 min, 10 min), then marks it `failed`. Admins see failed deliveries on `/admin` with a **Retry** button.
  - n8n replies `202` once it has accepted an event, so slow notification channels don't cause duplicate sends.
- **Idempotency:**
  - `eventId = <loanId>:<event>` is stable. The Remove Duplicates node drops a redelivered event.
  - The write-back key is `notify:<eventId>`, and Convex upserts on it.

### 2. Overdue reminders (`02-overdue-reminders.json`)

```
Schedule (daily 09:00) / Manual ─▶ sign ─▶ POST /automation/overdue-loans
 ─▶ one item per loan ─▶ Send reminder (mock) ─▶ sign ─▶ POST /automation/activity
```

- Convex returns approved loans whose `endDate < today` that have **no `sent` reminder today**. The response holds only what a reminder needs.
- Each reminder has the key `overdue:<loanId>:<YYYY-MM-DD>`, so there is at most one per loan per day, no matter how often the workflow runs or retries. The write-back is an upsert: a repeated `sent` does nothing, and a `sent` after a `failed` updates the row.
- A failure on one loan is recorded as `failed` for that loan and doesn't stop the others.
- The app shows the latest activity on each loan, e.g. *"⟳ Overdue reminder sent 2 days ago via mock · 3 reminders so far"*.

### 3. Error handler (`03-error-handler.json`)

Workflows 1 and 2 set it as their `errorWorkflow`. It sends the workflow name, failed node and error message (never the item data) to `POST /automation/failures`, keyed by execution ID. Admins see these under **Automation** on `/admin`. Together with the delivery status, this means a run cannot fail silently.

### Signing, in both directions

```
X-LendLoop-Timestamp: <unix seconds>
X-LendLoop-Signature: sha256=hex(HMAC_SHA256(secret, "<timestamp>.<raw body>"))
```

- The receiver verifies the **raw bytes**, not re-serialized JSON. The n8n Webhook node uses *Raw Body*, and Convex reads `req.text()`.
- It rejects timestamps more than 5 minutes off, which blocks replays.
- It compares in constant time.
- Convex limits bodies to 16 KB and returns a bare `401` without saying why.

### Notification channel

The task allows a logged mock notification, so *Send notification (mock)* and *Send reminder (mock)* write the message to the n8n execution log, with the email address masked (`o***@example.com`). For real email or Discord, replace that one node: its input already holds the recipient's first name, email and the message text.

---

## Security and data-minimization decisions

- **The public page shows name and category only.** The `tools.listPublic` query returns exactly `{_id, name, category}`. A test checks the key list, so a later change can't quietly add owner data.
- **Neighbors see first names only.** The board, requests and webhooks use first names, plus a Trusted Lender badge. Full names are visible only to admins.
- **Webhook payloads hold only what the recipient needs:** recipient first name and email, the other party's first name, tool name, dates and event type. Notes, descriptions, owner email and IDs beyond the loan are left out, and a test checks this. The n8n verify step also copies only the fields it uses.
- **Logs:** emails are masked in n8n logs. The error workflow sends metadata, not data.
- **Secrets:**
  - There is one secret per direction, kept in env files or Convex env and never in code or workflow JSON.
  - n8n's credential store is encrypted with `N8N_ENCRYPTION_KEY`.
  - Before writing this README I searched the repo for each secret value: no copies.
- **Network:** n8n is bound to `127.0.0.1` and the image version is pinned.
- **Input validation:** Convex validators check argument types. Handlers also trim and limit text lengths, validate ISO dates, refuse past start dates, cap loans at 30 days, block overlapping approvals and stop owners borrowing their own tools.
- **Soft delete:** removed listings keep their loan history for audit. Pending requests on a removed listing are auto-declined, and the borrower is notified.
- **Defense in depth:**
  - The `(app)` layout calls `auth.protect()`, so signed-out users are redirected before any app page renders.
  - The admin page checks the role before rendering.
  - The real gate is still the Convex function. Every admin query calls `requireAdmin`.

---

## Testing

```bash
npm test          # 17 Convex tests (convex-test + vitest)
npm run typecheck
npm run lint
npm run build
```

The tests cover:

- **Public data:** exact field list; signed-out callers are refused; new users are not admins.
- **Listings:** a non-owner can't edit or delete; an admin can remove but not edit.
- **Borrowing:**
  - only the owner approves
  - only the lender marks returned
  - only the borrower cancels
  - no self-borrowing, past dates or overlaps
  - request lists are private
- **Admin:** non-admins are refused every admin function; trusted flag and all-loans view work for admins.
- **Automation:**
  - one delivery per lifecycle event
  - minimal payload
  - an overdue loan is listed until a reminder is recorded, then skipped
  - a repeated write-back is a no-op
  - keys from another loan are rejected
  - HTTP endpoints reject unsigned, tampered, wrong-secret and stale requests

End-to-end checks I ran against the Docker n8n and local Convex:

| Check | Result |
|---|---|
| Seeded request → Convex → n8n → write-back | delivery `delivered`, activity row `sent` |
| Unsigned / tampered / stale / wrong-secret POST to the n8n webhook | `401` each |
| Replay of a delivered event | `202`, no second notification or row |
| Signed event that makes the workflow throw | error workflow posted it; row in `automationFailures` |
| Overdue workflow run twice on the same day | 1 reminder sent and recorded; second run `count: 0` |

---

## What I would change for production

- **Real channels:** use email (Postmark or SES) with templates, honor notification preferences and unsubscribe, and use Discord or Slack for the team.
- **Hosting:**
  - Convex cloud production deployment
  - Next.js on Vercel
  - n8n on managed n8n or a hardened self-host: Postgres instead of SQLite, queue mode with workers, TLS behind a reverse proxy, and an editor reachable only over SSO or VPN
- **Secret management:**
  - Move to a secrets manager (AWS Secrets Manager or Doppler) with scheduled rotation.
  - Support two active keys during a rotation (`kid` in the signature header).
  - Use n8n credentials (an HMAC credential type) instead of `$env`, so Code nodes don't need environment access.
- **Webhook reachability:**
  - n8n's production webhook URL behind TLS
  - optionally an IP allowlist for Convex egress
  - a per-delivery nonce store in addition to the timestamp window
- **Observability:**
  - Sentry for the Next.js client and Convex functions
  - Datadog or Axiom log streams from Convex
  - n8n execution metrics
  - alerts when a delivery reaches `failed` or a failure row appears, instead of waiting for an admin to look
- **Scale:**
  - paginate the board and admin lists
  - a status/date index for availability
  - batch the overdue query
  - Convex cron for cleaning up old deliveries
- **Auditability:**
  - an append-only audit log of admin actions (remove, trust, role change) with actor and reason
  - Clerk roles synced to Convex through a Clerk webhook, so admin isn't granted by CLI
- **Product:**
  - timezone-aware dates (currently UTC days)
  - pickup and return check-in photos
  - ratings that feed into Trusted Lender
  - rate limits on requests per user
