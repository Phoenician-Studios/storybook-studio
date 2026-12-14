import type { consentMethods } from "../../schema";

export type ConsentMethod = (typeof consentMethods)[number];

/** Who is being verified: the signed-in parent, for their own family. IDs only. */
export interface VpcSubject {
  readonly familyId: string;
  readonly parentUserId: string;
}

/** The result of a verification attempt. Never carries card, ID or other personal details. */
export type VpcVerificationResult = { readonly verified: true } | { readonly verified: false };

/**
 * A verifiable parental consent (VPC) method (SS-61). The method or vendor is
 * still to be chosen with counsel (SS-54), so the consent flow takes any
 * implementation of this interface. `recordParentalConsent` stores the
 * verifier's `method`, never one the client names, and only after `verify`
 * says yes.
 *
 * `verify` gets the raw form submission (untrusted: validate it) and decides
 * whether this parent is verified. A vendor that redirects or calls back with
 * a webhook (a card check, an ID check, a consent vendor) needs an extra
 * start step and a signed callback; add those with the vendor, behind this
 * same interface.
 */
export interface VpcVerifier {
  readonly method: ConsentMethod;
  verify(submission: unknown, subject: VpcSubject): Promise<VpcVerificationResult>;
}
