"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { LoanCard } from "@/components/LoanCard";
import { Badge, Button, Card, Empty, Loading, PageHeader } from "@/components/ui";
import { timeAgo } from "@/lib/format";

export default function AdminPage() {
  const me = useQuery(api.users.me);
  if (me === undefined) return <Loading />;
  // The UI check is cosmetic; every admin query below is enforced in Convex.
  if (me?.role !== "admin") return <Empty>This page is for admins.</Empty>;
  return (
    <>
      <PageHeader title="Admin" subtitle="Automation health, lenders and every loan. Remove listings from the board." />
      <div className="flex flex-col gap-10">
        <AutomationHealth />
        <Lenders />
        <AllLoans />
      </div>
    </>
  );
}

function H2({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">{children}</h2>;
}

function AutomationHealth() {
  const health = useQuery(api.admin.automationHealth);
  const retry = useMutation(api.admin.retryDelivery);
  if (health === undefined) return <Loading />;
  const allGood = health.failedDeliveries.length === 0 && health.n8nFailures.length === 0;
  return (
    <section>
      <H2>Automation</H2>
      <Card className="flex flex-col gap-4">
        <p className="text-sm">
          {allGood ? (
            <Badge tone="good">All automations healthy</Badge>
          ) : (
            <Badge tone="bad">Needs attention</Badge>
          )}{" "}
          <span className="text-muted">{health.pendingCount} webhook deliveries in flight</span>
        </p>
        {health.failedDeliveries.length > 0 && (
          <div>
            <h3 className="mb-2 text-sm font-medium">Webhooks to n8n that ran out of retries</h3>
            <ul className="flex flex-col gap-2">
              {health.failedDeliveries.map((d) => (
                <li key={d._id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span>
                    <code className="font-mono text-xs">{d.event}</code> · {d.attempts} attempts · {timeAgo(d.at)}
                    <span className="block text-xs text-danger">{d.lastError}</span>
                  </span>
                  <Button variant="secondary" onClick={() => retry({ deliveryId: d._id })}>
                    Retry
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {health.n8nFailures.length > 0 && (
          <div>
            <h3 className="mb-2 text-sm font-medium">Failed n8n runs (from the error workflow)</h3>
            <ul className="flex flex-col gap-2 text-sm">
              {health.n8nFailures.map((f) => (
                <li key={f._id}>
                  <span className="font-medium">{f.workflow}</span>
                  {f.node && <span className="text-muted"> at “{f.node}”</span>} · {timeAgo(f.at)}
                  <span className="block text-xs text-danger">{f.message}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>
    </section>
  );
}

function Lenders() {
  const users = useQuery(api.admin.users);
  const setTrusted = useMutation(api.admin.setTrusted);
  if (users === undefined) return <Loading />;
  return (
    <section>
      <H2>Members</H2>
      <Card className="divide-y divide-line p-0">
        {users.map((u) => (
          <div key={u._id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{u.name}</span>
              {u.role === "admin" && <Badge tone="accent">Admin</Badge>}
              {u.trustedLender && <Badge tone="good">Trusted Lender</Badge>}
              <span className="text-xs text-muted">
                {u.listings} listing{u.listings === 1 ? "" : "s"}
              </span>
            </div>
            <Button variant="secondary" onClick={() => setTrusted({ userId: u._id, trusted: !u.trustedLender })}>
              {u.trustedLender ? "Remove Trusted badge" : "Mark Trusted Lender"}
            </Button>
          </div>
        ))}
      </Card>
    </section>
  );
}

function AllLoans() {
  const loans = useQuery(api.loans.all);
  if (loans === undefined) return <Loading />;
  return (
    <section>
      <H2>All loans ({loans.length})</H2>
      {loans.length === 0 ? (
        <Empty>No loans yet.</Empty>
      ) : (
        <div className="flex flex-col gap-3">
          {loans.map((l) => (
            <LoanCard key={l._id} loan={l} subtitle={<>{l.borrowerName} from {l.ownerName}</>} />
          ))}
        </div>
      )}
    </section>
  );
}
