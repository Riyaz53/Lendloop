"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../../../../convex/_generated/api";
import { LoanCard, type Loan } from "@/components/LoanCard";
import { Button, Empty, ErrorText, Loading, PageHeader } from "@/components/ui";
import { errorMessage } from "@/lib/format";

export default function IncomingPage() {
  const loans = useQuery(api.loans.incoming);
  const pending = loans?.filter((l) => l.status === "pending") ?? [];
  const active = loans?.filter((l) => l.status === "approved") ?? [];
  const past = loans?.filter((l) => l.status !== "pending" && l.status !== "approved") ?? [];

  return (
    <>
      <PageHeader title="Incoming requests" subtitle="Neighbors who want to borrow your tools." />
      {loans === undefined ? (
        <Loading />
      ) : loans.length === 0 ? (
        <Empty>No one has asked to borrow anything yet.</Empty>
      ) : (
        <div className="flex flex-col gap-8">
          <Section title="Waiting for you" loans={pending} empty="Nothing to decide right now." />
          <Section title="Out on loan" loans={active} empty="Nothing is lent out." />
          {past.length > 0 && <Section title="History" loans={past} />}
        </div>
      )}
    </>
  );
}

function Section({ title, loans, empty }: { title: string; loans: Loan[]; empty?: string }) {
  return (
    <section>
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">
        {title} <span className="font-normal">({loans.length})</span>
      </h2>
      {loans.length === 0 ? (
        <p className="text-sm text-muted">{empty}</p>
      ) : (
        <div className="flex flex-col gap-3">
          {loans.map((l) => (
            <Row key={l._id} loan={l} />
          ))}
        </div>
      )}
    </section>
  );
}

function Row({ loan }: { loan: Loan }) {
  const decide = useMutation(api.loans.decide);
  const markReturned = useMutation(api.loans.markReturned);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <LoanCard
        loan={loan}
        subtitle={<>requested by {loan.borrowerName}</>}
        actions={
          loan.status === "pending" ? (
            <>
              <Button disabled={busy} onClick={() => run(() => decide({ loanId: loan._id, decision: "approve" }))}>
                Approve
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => run(() => decide({ loanId: loan._id, decision: "decline" }))}>
                Decline
              </Button>
            </>
          ) : loan.status === "approved" ? (
            <Button variant="secondary" disabled={busy} onClick={() => run(() => markReturned({ loanId: loan._id }))}>
              Mark returned
            </Button>
          ) : null
        }
      />
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
