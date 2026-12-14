import type { ConsentMethod, VpcVerifier } from "@storybook-studio/db/access";
import { z } from "zod";

// The verifiable parental consent (VPC) method for each environment (SS-61).
// The method or vendor is still to be chosen with counsel (SS-54), so no
// deployed environment has one: there the consent page says verification
// isn't available yet and the server refuses to record consent. Nothing
// runs half-configured.
//
// To add the chosen method: implement VpcVerifier (packages/db/src/access/
// consent/verifier.ts), return it here for dev, staging and production, and
// add its form fields (named `vpc_*`) to components/consent/VerifyFields.tsx.

const localTestSubmission = z.object({ vpc_local_test: z.literal("confirm") });

/**
 * A stand-in for local development and the E2E tests. It proves nothing
 * about who the parent is, and it is recorded as `local_test`, never as a
 * real method. Only offered when APP_ENV is `local`.
 */
export const localTestVerifier: VpcVerifier = {
  method: "local_test",
  async verify(submission) {
    return { verified: localTestSubmission.safeParse(submission).success };
  },
};

/** The VPC verifier for an environment, or null when none is configured (fail closed). */
export function vpcVerifierFor(appEnv: string): VpcVerifier | null {
  return appEnv === "local" ? localTestVerifier : null;
}

/** How each method reads in the parent's consent record. */
export const methodLabels: { readonly [M in ConsentMethod]: string } = {
  card_check: "Card check",
  id_check: "Government ID check",
  knowledge_based: "Knowledge-based questions",
  text_plus: "Text plus confirmation",
  consent_vendor: "Consent provider",
  local_test: "Local test check (development only, not a real verification)",
};
