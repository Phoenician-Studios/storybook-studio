import type { ConsentMethod, VpcVerifier } from "@storybook-studio/db/access";
import { z } from "zod";

// The verifiable parental consent (VPC) method for each environment (SS-61).
// The method or vendor is still to be chosen with counsel (SS-54). Until
// then local development and staging offer a test stand-in. Everywhere else
// the consent page says verification isn't available yet and the server
// refuses to record consent. Nothing runs half-configured.
//
// To add the chosen method: implement VpcVerifier (packages/db/src/access/
// consent/verifier.ts), return it here for dev, staging and production, and
// add its form fields (named `vpc_*`) to components/consent/VerifyFields.tsx.
// Take staging out of testVerifierEnvs in the same change.

const localTestSubmission = z.object({ vpc_local_test: z.literal("confirm") });

/**
 * The only environments that offer the test stand-in. Staging is an owner
 * decision (2026-12-23, SS-215): it is for the team only, behind Cloudflare
 * Access, with made-up children. Never add production.
 */
const testVerifierEnvs: readonly string[] = ["local", "staging"];

/**
 * A stand-in for local development, the E2E tests and staging. It proves
 * nothing about who the parent is, and it is recorded as `local_test`, never
 * as a real method.
 */
export const localTestVerifier: VpcVerifier = {
  method: "local_test",
  async verify(submission) {
    return { verified: localTestSubmission.safeParse(submission).success };
  },
};

/** The VPC verifier for an environment, or null when none is configured (fail closed). */
export function vpcVerifierFor(appEnv: string): VpcVerifier | null {
  return testVerifierEnvs.includes(appEnv) ? localTestVerifier : null;
}

/** How each method reads in the parent's consent record. */
export const methodLabels: { readonly [M in ConsentMethod]: string } = {
  card_check: "Card check",
  id_check: "Government ID check",
  knowledge_based: "Knowledge-based questions",
  text_plus: "Text plus confirmation",
  consent_vendor: "Consent provider",
  local_test: "Test check (not a real verification)",
};
