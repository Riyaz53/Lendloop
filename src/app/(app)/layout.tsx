import { Suspense, type ReactNode } from "react";
import { auth } from "@clerk/nextjs/server";
import { AppShell } from "@/components/AppShell";
import { Loading } from "@/components/ui";

// Signed-out visitors are sent to sign in before any app page renders. This is
// a UX guard; every Convex function still checks identity and role itself.
export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <Suspense fallback={<Loading />}>
      <SignedInOnly>{children}</SignedInOnly>
    </Suspense>
  );
}

async function SignedInOnly({ children }: { children: ReactNode }) {
  await auth.protect();
  return <AppShell>{children}</AppShell>;
}
