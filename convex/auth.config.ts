import type { AuthConfig } from "convex/server";

// Convex verifies Clerk-issued JWTs. CLERK_JWT_ISSUER_DOMAIN is your Clerk
// Frontend API URL (Clerk dashboard -> Integrations -> Convex, or the
// "convex" JWT template's issuer). Set it with `npx convex env set`.
export default {
  providers: [
    {
      domain: process.env.CLERK_JWT_ISSUER_DOMAIN!,
      applicationID: "convex",
    },
  ],
} satisfies AuthConfig;
