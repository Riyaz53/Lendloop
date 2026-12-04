"use client";

import type { ReactNode } from "react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";
import { Badge, Card } from "@/components/ui";
import { formatRange, timeAgo } from "@/lib/format";

export type Loan = FunctionReturnType<typeof api.loans.myRequests>[number];

const STATUS_TONE = {
  pending: "warn",
  approved: "good",
  declined: "bad",
  cancelled: "neutral",
  returned: "neutral",
} as const;

export function StatusBadge({ loan }: { loan: Pick<Loan, "status" | "overdue"> }) {
  if (loan.overdue) return <Badge tone="bad">Overdue</Badge>;
  return <Badge tone={STATUS_TONE[loan.status]}>{loan.status[0].toUpperCase() + loan.status.slice(1)}</Badge>;
}

/** "Reminder sent 2 days ago" style line from the n8n write-backs. */
export function ActivityLine({ activity }: { activity: Loan["activity"] }) {
  if (activity.length === 0) return null;
  const latest = activity[0];
  const what = latest.kind === "overdue_reminder" ? "Overdue reminder" : "Notification";
  const verb = latest.status === "sent" ? "sent" : "failed";
  const reminders = activity.filter((a) => a.kind === "overdue_reminder" && a.status === "sent").length;
  return (
    <p className={`text-xs ${latest.status === "failed" ? "text-danger" : "text-muted"}`}>
      <span aria-hidden="true">⟳ </span>
      {what} {verb} {timeAgo(latest.at)} via {latest.channel}
      {reminders > 1 && ` · ${reminders} reminders so far`}
    </p>
  );
}

export function LoanCard({ loan, subtitle, actions }: { loan: Loan; subtitle: ReactNode; actions?: ReactNode }) {
  return (
    <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{loan.tool.name}</span>
          <StatusBadge loan={loan} />
          {loan.tool.removed && <Badge>Listing removed</Badge>}
        </div>
        <p className="text-sm text-muted">
          {formatRange(loan.startDate, loan.endDate)} · {subtitle}
        </p>
        {loan.note && <p className="text-sm italic text-muted">“{loan.note}”</p>}
        <ActivityLine activity={loan.activity} />
      </div>
      {actions && <div className="flex shrink-0 gap-2">{actions}</div>}
    </Card>
  );
}
