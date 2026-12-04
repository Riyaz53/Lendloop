"use client";

import { useMutation, useQuery } from "convex/react";
import { useState, type FormEvent } from "react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import { Badge, Button, Card, Empty, ErrorText, Field, Loading, PageHeader, inputClass } from "@/components/ui";
import {
  CATEGORIES,
  CATEGORY_LABEL,
  CONDITIONS,
  CONDITION_LABEL,
  errorMessage,
  formatDate,
  type Category,
  type Condition,
} from "@/lib/format";

type Listing = FunctionReturnType<typeof api.tools.mine>[number];
type Draft = { name: string; category: Category; condition: Condition; description: string };

const EMPTY: Draft = { name: "", category: "power_tools", condition: "good", description: "" };

export default function ListingsPage() {
  const listings = useQuery(api.tools.mine);
  const [creating, setCreating] = useState(false);

  return (
    <>
      <PageHeader
        title="My listings"
        subtitle="Tools you're lending to the neighborhood."
        action={!creating && <Button onClick={() => setCreating(true)}>+ List a tool</Button>}
      />
      {creating && (
        <Card className="mb-5">
          <ToolForm onDone={() => setCreating(false)} />
        </Card>
      )}
      {listings === undefined ? (
        <Loading />
      ) : listings.length === 0 ? (
        !creating && <Empty>You haven&apos;t listed anything yet.</Empty>
      ) : (
        <div className="flex flex-col gap-3">
          {listings.map((l) => (
            <ListingRow key={l._id} listing={l} />
          ))}
        </div>
      )}
    </>
  );
}

function ListingRow({ listing }: { listing: Listing }) {
  const [editing, setEditing] = useState(false);
  const remove = useMutation(api.tools.remove);
  const [error, setError] = useState("");

  if (editing) {
    return (
      <Card>
        <ToolForm listing={listing} onDone={() => setEditing(false)} />
      </Card>
    );
  }

  async function onDelete() {
    if (!window.confirm(`Delete “${listing.name}”? Pending requests will be declined.`)) return;
    try {
      await remove({ toolId: listing._id });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const a = listing.availability;
  return (
    <Card className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{listing.name}</span>
            {a.state === "on_loan" ? (
              <Badge tone="warn">On loan until {formatDate(a.until)}</Badge>
            ) : (
              <Badge tone="good">Available</Badge>
            )}
            {listing.pendingRequests > 0 && (
              <Badge tone="warn">
                {listing.pendingRequests} pending request{listing.pendingRequests > 1 ? "s" : ""}
              </Badge>
            )}
          </div>
          <p className="text-xs text-muted">
            {CATEGORY_LABEL[listing.category]} · {CONDITION_LABEL[listing.condition]}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setEditing(true)}>
            Edit
          </Button>
          <Button variant="danger" onClick={onDelete}>
            Delete
          </Button>
        </div>
      </div>
      {listing.description && <p className="text-sm text-muted">{listing.description}</p>}
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}

function ToolForm({ listing, onDone }: { listing?: Listing; onDone: () => void }) {
  const create = useMutation(api.tools.create);
  const update = useMutation(api.tools.update);
  const [draft, setDraft] = useState<Draft>(
    listing
      ? { name: listing.name, category: listing.category, condition: listing.condition, description: listing.description }
      : EMPTY,
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (listing) await update({ toolId: listing._id, ...draft });
      else await create(draft);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <h2 className="font-medium">{listing ? `Edit ${listing.name}` : "List a tool"}</h2>
      <Field label="Name">
        <input required minLength={2} maxLength={60} value={draft.name} onChange={(e) => set("name", e.target.value)} className={inputClass} placeholder="Cordless drill" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Category">
          <select value={draft.category} onChange={(e) => set("category", e.target.value as Category)} className={inputClass}>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABEL[c]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Condition">
          <select value={draft.condition} onChange={(e) => set("condition", e.target.value as Condition)} className={inputClass}>
            {CONDITIONS.map((c) => (
              <option key={c} value={c}>
                {CONDITION_LABEL[c]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Short description" hint="Up to 400 characters. What's included, any quirks.">
        <textarea rows={3} maxLength={400} value={draft.description} onChange={(e) => set("description", e.target.value)} className={inputClass} />
      </Field>
      <ErrorText>{error}</ErrorText>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : listing ? "Save changes" : "List tool"}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
