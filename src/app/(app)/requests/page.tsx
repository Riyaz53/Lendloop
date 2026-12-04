"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "../../../../convex/_generated/api";
import { LoanCard, type Loan } from "@/components/LoanCard";
import { Button, Empty, ErrorText, Loading, PageHeader } from "@/components/ui";
import { errorMessage } from "@/lib/format";

export default function RequestsPage() {
  const loans = useQuery(api.loans.myRequests);
  return (
    <>
      <PageHeader title="My requests" subtitle="Things you've asked to borrow." />
      {loans === undefined ? (
        <Loading />
      ) : loans.length === 0 ? (
        <Empty>No requests yet. Find something on the board.</Empty>
      ) : (
        <div className="flex flex-col gap-3">
          {loans.map((l) => (
            <Row key={l._id} loan={l} />
          ))}
        </div>
      )}
    </>
  );
}

function Row({ loan }: { loan: Loan }) {
  const cancel = useMutation(api.loans.cancel);
  const [error, setError] = useState("");
  return (
    <div>
      <LoanCard
        loan={loan}
        subtitle={<>from {loan.ownerName}{loan.ownerTrusted && " (Trusted Lender)"}</>}
        actions={
          loan.status === "pending" && (
            <Button
              variant="ghost"
              onClick={() => cancel({ loanId: loan._id }).catch((e) => setError(errorMessage(e)))}
            >
              Cancel request
            </Button>
          )
        }
      />
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
