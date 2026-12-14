import { describe, expect, it } from "vitest";
import {
  isLegalHoldReasonCode,
  legalHoldMaximumDays,
  legalHoldReasonCodes,
  legalHoldRecordDays,
  legalHoldStaffClearReasons,
  legalHoldTerms,
  retentionSchedule,
} from "../src";

// The legal-hold terms (SS-167). INTERIM, pending attorney review.

describe("legal hold terms", () => {
  it("has terms for every reason code and no others", () => {
    expect(Object.keys(legalHoldTerms).sort()).toEqual([...legalHoldReasonCodes].sort());
  });

  it("keeps an NCMEC report hold for at least 1 year (18 U.S.C. §2258A(h), REPORT Act)", () => {
    expect(legalHoldTerms.ncmec_report.minimumDays).toBe(365);
    expect(legalHoldTerms.ncmec_report.defaultDays).toBe(365);
    // Only a hold set on the wrong family ends early.
    expect(legalHoldTerms.ncmec_report.earlyClearReasons).toEqual(["set_in_error"]);
  });

  it("keeps a law-enforcement preservation request for at least 90 days (18 U.S.C. §2703(f)(2))", () => {
    expect(legalHoldTerms.law_enforcement_request.minimumDays).toBe(90);
    expect(legalHoldTerms.law_enforcement_request.defaultDays).toBe(90);
    expect(legalHoldTerms.law_enforcement_request.earlyClearReasons).not.toContain("matter_closed");
  });

  it("holds abuse investigations for 1 year by default (interim positions, SS-109)", () => {
    expect(legalHoldTerms.abuse_investigation.defaultDays).toBe(365);
  });

  it("defaults sit between each code's minimum and the maximum, and nothing is indefinite", () => {
    for (const code of legalHoldReasonCodes) {
      const t = legalHoldTerms[code];
      expect(t.minimumDays, code).toBeGreaterThanOrEqual(1);
      expect(t.defaultDays, code).toBeGreaterThanOrEqual(t.minimumDays);
      expect(t.defaultDays, code).toBeLessThanOrEqual(legalHoldMaximumDays);
      expect(t.earlyClearReasons, code).toContain("set_in_error");
      for (const r of t.earlyClearReasons) expect(legalHoldStaffClearReasons, code).toContain(r);
      expect(t.basis.length, code).toBeGreaterThan(0);
    }
    expect(Number.isFinite(legalHoldMaximumDays)).toBe(true);
    expect(legalHoldRecordDays).toBe(3 * 365);
  });

  it("recognizes only its own codes", () => {
    expect(isLegalHoldReasonCode("ncmec_report")).toBe(true);
    expect(isLegalHoldReasonCode("because")).toBe(false);
    expect(isLegalHoldReasonCode("toString")).toBe(false);
  });
});

describe("the published schedule agrees with the hold terms", () => {
  const row = retentionSchedule.find((r) => r.id === "safety_holds");

  it("is enforced by a job now (SS-167), so it gives no reason it isn't", () => {
    expect(row?.notEnforcedByJob).toBeUndefined();
  });

  it("names the NCMEC year, the 90-day preservation request and the 3-year record", () => {
    expect(legalHoldTerms.ncmec_report.defaultDays).toBe(365);
    expect(row?.keptFor).toMatch(/1 year from a report to NCMEC/);
    expect(row?.keptFor).toMatch(new RegExp(`${legalHoldTerms.law_enforcement_request.defaultDays} days for a law-enforcement preservation request`));
    expect(row?.deletion).toMatch(new RegExp(`${legalHoldRecordDays / 365} years after it ends`));
    expect(row?.deletion).toMatch(/resumes automatically/);
  });
});
