"use client";

import { useMutation, useQuery } from "convex/react";
import { useState, type FormEvent } from "react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import { Badge, Button, Card, Empty, ErrorText, Field, Loading, PageHeader, inputClass } from "@/components/ui";
import { CATEGORIES, CATEGORY_LABEL, CONDITION_LABEL, errorMessage, formatDate, todayIso, type Category } from "@/lib/format";

type Tool = FunctionReturnType<typeof api.tools.list>[number];

export default function BoardPage() {
  const [category, setCategory] = useState<Category | undefined>();
  const tools = useQuery(api.tools.list, { category });
  const me = useQuery(api.users.me);

  return (
    <>
      <PageHeader title="Tool board" subtitle="Everything your neighbors are lending." />
      <div role="group" aria-label="Filter by category" className="mb-5 flex flex-wrap gap-2">
        <Chip active={!category} onClick={() => setCategory(undefined)}>
          All
        </Chip>
        {CATEGORIES.map((c) => (
          <Chip key={c} active={category === c} onClick={() => setCategory(c)}>
            {CATEGORY_LABEL[c]}
          </Chip>
        ))}
      </div>
      {tools === undefined ? (
        <Loading />
      ) : tools.length === 0 ? (
        <Empty>No tools in this category yet.</Empty>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {tools.map((t) => (
            <ToolCard key={t._id} tool={t} isAdmin={me?.role === "admin"} />
          ))}
        </div>
      )}
    </>
  );
}

function Chip({ active, children, onClick }: { active: boolean; children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-full border px-3 py-1 text-sm transition ${
        active ? "border-ink bg-ink text-white" : "border-line bg-card text-muted hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

function Availability({ a }: { a: Tool["availability"] }) {
  if (a.state === "on_loan") return <Badge tone="warn">On loan until {formatDate(a.until)}</Badge>;
  if (a.state === "booked") return <Badge tone="good">Available · booked from {formatDate(a.from)}</Badge>;
  return <Badge tone="good">Available</Badge>;
}

function ToolCard({ tool, isAdmin }: { tool: Tool; isAdmin: boolean }) {
  const [open, setOpen] = useState(false);
  const remove = useMutation(api.tools.remove);
  const [error, setError] = useState("");

  async function adminRemove() {
    if (!window.confirm(`Remove “${tool.name}” from the board? Pending requests will be declined.`)) return;
    try {
      await remove({ toolId: tool._id });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-medium">{tool.name}</h2>
          <p className="text-xs text-muted">
            {CATEGORY_LABEL[tool.category]} · {CONDITION_LABEL[tool.condition]} · lent by {tool.isMine ? "you" : tool.owner.name}
            {tool.owner.trusted && " ✓"}
          </p>
        </div>
        <Availability a={tool.availability} />
      </div>
      {tool.description && <p className="text-sm text-muted">{tool.description}</p>}
      {tool.owner.trusted && (
        <div>
          <Badge tone="good">Trusted Lender</Badge>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {tool.isMine ? (
          <span className="text-sm text-muted">Your listing</span>
        ) : tool.myOpenRequest ? (
          <span className="text-sm text-muted">You have a {tool.myOpenRequest.status} request</span>
        ) : (
          !open && (
            <Button variant="secondary" onClick={() => setOpen(true)}>
              Request to borrow
            </Button>
          )
        )}
        {isAdmin && !tool.isMine && (
          <Button variant="danger" onClick={adminRemove}>
            Remove listing
          </Button>
        )}
      </div>
      <ErrorText>{error}</ErrorText>
      {open && <RequestForm tool={tool} onDone={() => setOpen(false)} />}
    </Card>
  );
}

function RequestForm({ tool, onDone }: { tool: Tool; onDone: () => void }) {
  const request = useMutation(api.loans.request);
  const today = todayIso();
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await request({ toolId: tool._id, startDate: start, endDate: end, note: note || undefined });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 border-t border-line pt-3">
      <div className="grid grid-cols-2 gap-3">
        <Field label="From">
          <input type="date" required min={today} value={start} onChange={(e) => {
            setStart(e.target.value);
            if (end < e.target.value) setEnd(e.target.value);
          }} className={inputClass} />
        </Field>
        <Field label="Until">
          <input type="date" required min={start} value={end} onChange={(e) => setEnd(e.target.value)} className={inputClass} />
        </Field>
      </div>
      <Field label="Note to the lender" hint="Optional. What it's for, when you can pick it up.">
        <input value={note} maxLength={280} onChange={(e) => setNote(e.target.value)} className={inputClass} />
      </Field>
      <ErrorText>{error}</ErrorText>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? "Sending…" : "Send request"}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
