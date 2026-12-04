"use client";

import Link from "next/link";
import { SignInButton } from "@clerk/nextjs";
import { Authenticated, AuthLoading, Unauthenticated, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Badge, Empty, Loading, Logo } from "@/components/ui";
import { CATEGORY_LABEL } from "@/lib/format";

export default function Home() {
  const tools = useQuery(api.tools.listPublic);

  return (
    <div className="mx-auto w-full max-w-5xl px-5">
      <header className="flex items-center justify-between py-5">
        <Logo />
        <AuthButton />
      </header>

      <section className="py-14 sm:py-20">
        <h1 className="max-w-2xl text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">
          Borrow what you need.
          <br />
          <span className="text-accent">Lend what you don&apos;t.</span>
        </h1>
        <p className="mt-4 max-w-xl text-muted">
          LendLoop is a tool shelf for your street. List the drill you use twice a year, borrow a tent for the weekend,
          and get a nudge when something is due back.
        </p>
        <div className="mt-8">
          <AuthButton large />
        </div>
      </section>

      <section className="pb-20">
        <div className="mb-4 flex items-baseline justify-between">
          <h2 className="text-lg font-semibold">Available now</h2>
          {tools && <span className="text-sm text-muted">{tools.length} tools</span>}
        </div>
        {tools === undefined ? (
          <Loading />
        ) : tools.length === 0 ? (
          <Empty>Nothing listed yet. Be the first to lend something.</Empty>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {tools.map((t) => (
              <li key={t._id} className="flex items-center justify-between rounded-xl border border-line bg-card px-4 py-3">
                <span className="font-medium">{t.name}</span>
                <Badge>{CATEGORY_LABEL[t.category]}</Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function AuthButton({ large = false }: { large?: boolean }) {
  const cls = `rounded-lg bg-accent font-medium text-white transition hover:brightness-110 ${large ? "px-5 py-3" : "px-3.5 py-2 text-sm"}`;
  return (
    <>
      <AuthLoading>
        <span className={`${cls} opacity-50`}>…</span>
      </AuthLoading>
      <Unauthenticated>
        <SignInButton mode="modal" forceRedirectUrl="/board">
          <button className={cls}>Sign in to lend or borrow</button>
        </SignInButton>
      </Unauthenticated>
      <Authenticated>
        <Link href="/board" className={cls}>
          Open the board →
        </Link>
      </Authenticated>
    </>
  );
}
