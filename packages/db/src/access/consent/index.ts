// Verifiable parental consent (SS-61): records, revocation and the pluggable
// verification method. See docs/consent.md.
export {
  getConsentStatus,
  listConsentHistory,
  recordParentalConsent,
  revokeParentalConsent,
  type ConsentHistoryEntry,
  type ConsentStatus,
  type ParentalConsentInput,
  type ParentalConsentView,
} from "./consent";
export { ConsentVerificationError } from "./errors";
export { setSeparateConsent, type SeparateConsentChange } from "./separate";
export type { ConsentMethod, VpcSubject, VpcVerificationResult, VpcVerifier } from "./verifier";
