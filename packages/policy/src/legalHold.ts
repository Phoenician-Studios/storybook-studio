// Legal holds (SS-167): why staff may pause every deletion of a family's
// data, and for how long. Pure data, shared by the data-access layer (which
// validates against it), the retention sweep (which ends expired holds) and
// docs/legal-hold.md.
//
// INTERIM, pending attorney review. The periods follow the Confluence page
// "Storybook Studio – Interim legal positions (pre-attorney)" (SS-108,
// SS-109, SS-115) where it answers; the rest were researched for SS-167 and
// are marked as such. A licensed attorney must confirm every row before launch.

/**
 * Why a family is on hold. A closed list: staff pick a code and never type a
 * reason, so nothing about the child or the report is written down here.
 * Must match `legalHoldReasonCodes` in packages/db/src/schema/enums.ts (a test
 * there checks it).
 */
export const legalHoldReasonCodes = ["ncmec_report", "law_enforcement_request", "abuse_investigation", "litigation"] as const;

export type LegalHoldReasonCode = (typeof legalHoldReasonCodes)[number];

/**
 * Why staff end a hold before it expires. `expired` is not here: only the
 * retention sweep records that. Must match `legalHoldClearReasons` in
 * packages/db (minus `expired`).
 */
export const legalHoldStaffClearReasons = ["set_in_error", "matter_closed", "released_by_authority"] as const;

export type LegalHoldStaffClearReason = (typeof legalHoldStaffClearReasons)[number];

export interface LegalHoldTerms {
  /** The expiry staff get when they don't give one, in days from setting the hold. */
  readonly defaultDays: number;
  /**
   * The shortest hold the law allows, in days from setting it. Staff can't
   * set an earlier expiry, and can end the hold before this only for one of
   * `earlyClearReasons`.
   */
  readonly minimumDays: number;
  /** Clear reasons that may end the hold before `minimumDays`. */
  readonly earlyClearReasons: readonly LegalHoldStaffClearReason[];
  /** Why, in a line, for docs and review. INTERIM, pending attorney review. */
  readonly basis: string;
}

/**
 * The terms of each reason code. INTERIM, pending attorney review.
 */
export const legalHoldTerms: { readonly [C in LegalHoldReasonCode]: LegalHoldTerms } = {
  // Interim legal positions, SS-108: the REPORT Act (Pub. L. 118-59) extended
  // the preservation duty in 18 U.S.C. §2258A(h) from 90 days to 1 year after
  // a CyberTipline report. A hold set in error (wrong family) may be ended
  // early; nothing else ends it before the year is up.
  ncmec_report: {
    defaultDays: 365,
    minimumDays: 365,
    earlyClearReasons: ["set_in_error"],
    basis: "18 U.S.C. §2258A(h) as amended by the REPORT Act: preserve for 1 year after a CyberTipline report (interim legal positions, SS-108).",
  },
  // Researched for SS-167 (text verified 2026-12-14, Cornell LII): 18 U.S.C.
  // §2703(f)(2) requires a provider to preserve records for 90 days after a
  // governmental preservation request, "extended for an additional 90-day
  // period upon a renewed request" (staff extend the hold by setting it again). The agency withdrawing the request ends it early.
  law_enforcement_request: {
    defaultDays: 90,
    minimumDays: 90,
    earlyClearReasons: ["set_in_error", "released_by_authority"],
    basis: "18 U.S.C. §2703(f)(2): preserve for 90 days after a governmental request, 90 more on a renewed request (researched for SS-167).",
  },
  // Interim legal positions, SS-109: a credible abuse disclosure reported to
  // state CPS holds the book and its history for 1 year, or as the
  // authorities ask. No statute sets a floor, so it can end early once the
  // matter is closed or the authority releases it.
  abuse_investigation: {
    defaultDays: 365,
    minimumDays: 1,
    earlyClearReasons: ["set_in_error", "matter_closed", "released_by_authority"],
    basis: "Interim legal positions, SS-109: keep 1 year after a CPS report, or as the authorities ask; no statutory floor.",
  },
  // Researched for SS-167: no statute sets a period. The duty to preserve
  // runs while litigation is pending or reasonably anticipated (FRCP 37(e)
  // and the common-law duty to preserve), so the hold gets a 1-year expiry
  // that forces a review, and staff extend it while the matter is open.
  litigation: {
    defaultDays: 365,
    minimumDays: 1,
    earlyClearReasons: ["set_in_error", "matter_closed", "released_by_authority"],
    basis: "Duty to preserve while litigation is pending or reasonably anticipated (FRCP 37(e)); 1-year review expiry, extend while open (researched for SS-167).",
  },
};

/**
 * No hold is set for longer than this in one go (2 years), so none is
 * indefinite: a longer hold is extended by setting it again, which writes a
 * new audit row. INTERIM, pending attorney review.
 */
export const legalHoldMaximumDays = 730;

/**
 * The record that a hold existed (the hold row and its audit events: IDs,
 * codes and dates, no content) is deleted this many days after the hold
 * ended (3 years), matching the audit-log row of the retention schedule.
 * INTERIM, pending attorney review.
 */
export const legalHoldRecordDays = 1095;

export function isLegalHoldReasonCode(value: string): value is LegalHoldReasonCode {
  return (legalHoldReasonCodes as readonly string[]).includes(value);
}
