import { describe, expect, it } from "vitest";
import { accountDeletionGraceDays, accountDeletionKeeps, daysToMs, minimumWarningDays, parentRecordSchedule, retentionPeriods, retentionSchedule, waitlistPeriods, waitlistRetentionSchedule, staffAuthPeriods, staffRetentionSchedule } from "../src";

// The written retention schedule (COPPA §312.10) shown in the direct notice
// (SS-163). Interim periods, pending attorney review.

describe("the retention schedule", () => {
  it("has unique ids and fills every column", () => {
    expect(new Set(retentionSchedule.map((row) => row.id)).size).toBe(retentionSchedule.length);
    for (const row of retentionSchedule) {
      expect(row.data.trim().length, row.id).toBeGreaterThan(0);
      expect(row.keptFor.trim().length, row.id).toBeGreaterThan(0);
      expect(row.deletion.trim().length, row.id).toBeGreaterThan(0);
    }
  });

  it("never keeps anything indefinitely", () => {
    for (const row of retentionSchedule) {
      expect(`${row.keptFor} ${row.deletion}`, row.id).not.toMatch(/indefinite|forever|permanent/i);
    }
  });

  it("covers the data the interim schedule names", () => {
    const ids = retentionSchedule.map((row) => row.id);
    for (const id of ["raw_uploads", "untouched_drafts", "books_and_account", "narration", "child_profile", "ai_use_log", "ai_request_logs", "ai_rate_limits", "moderation_flags", "safety_holds", "print_files", "consent_records", "service_logs", "backups", "withdrawn_consent"]) {
      expect(ids).toContain(id);
    }
  });

  it("keeps AI rate-limit windows only until the next nightly clean-up (SS-34)", () => {
    const row = retentionSchedule.find((r) => r.id === "ai_rate_limits");
    expect(row?.keptFor).toMatch(/next nightly clean-up/);
    expect(row?.data).toMatch(/never content/);
  });

  it("deletes raw uploads after processing and narration with its book", () => {
    const byId = new Map(retentionSchedule.map((row) => [row.id, row]));
    expect(byId.get("raw_uploads")?.deletion).toMatch(/24 hours of processing/);
    expect(byId.get("narration")?.deletion).toMatch(/with the book/);
  });

  // SS-115: the jobs read retentionPeriods; parents read the rows. They must agree.
  describe("the periods the jobs read match what parents are told (SS-115)", () => {
    const byId = new Map(retentionSchedule.map((row) => [row.id, row]));
    const month = 365 / 12;

    it("print files (SS-97): 60 days after delivery, 90 after shipping, 30 after a cancellation", () => {
      const row = byId.get("print_files");
      expect(row?.notEnforcedByJob).toBeUndefined();
      expect(row?.keptFor).toMatch(/60 days after delivery/);
      expect(row?.keptFor).toMatch(/90 days after shipping/);
      expect(row?.keptFor).toMatch(/30 days after an order is cancelled/);
      expect(row?.deletion).toMatch(/with the book/);
      expect(retentionPeriods.printFileAfterDeliveryDays).toBe(60);
      expect(retentionPeriods.printFileAfterShipDays).toBe(90);
      expect(retentionPeriods.printFileAfterCancelDays).toBe(30);
      // The shipping backstop never deletes sooner than the delivery period would.
      expect(retentionPeriods.printFileAfterShipDays).toBeGreaterThanOrEqual(retentionPeriods.printFileAfterDeliveryDays);
    });

    it("untouched drafts: deleted at 12 months, warned at 11", () => {
      expect(byId.get("untouched_drafts")?.keptFor).toBe("12 months");
      expect(byId.get("untouched_drafts")?.deletion).toMatch(/at 11 months/);
      expect(Math.round(retentionPeriods.untouchedDraftDays / month)).toBe(12);
      expect(Math.round(retentionPeriods.untouchedDraftWarningDays / month)).toBe(11);
    });

    it("inactive accounts: 24 months, warned at 60 and 30 days", () => {
      expect(byId.get("books_and_account")?.deletion).toMatch(/24 months/);
      expect(byId.get("books_and_account")?.deletion).toMatch(/60 and 30 days/);
      expect(Math.round(retentionPeriods.inactiveAccountDays / month)).toBe(24);
      expect(retentionPeriods.inactiveAccountWarningDaysBefore).toEqual([60, 30]);
    });

    it("narration, moderation flags, deletion requests and backups", () => {
      expect(byId.get("narration")?.deletion).toMatch(new RegExp(`within ${retentionPeriods.narrationOffDays} days`));
      expect(byId.get("moderation_flags")?.keptFor).toMatch(/12 months/);
      expect(Math.round(retentionPeriods.moderationFlagDays / month)).toBe(12);
      expect(byId.get("moderation_flags")?.keptFor).toMatch(/24 months after it was raised/);
      expect(Math.round(retentionPeriods.moderationFlagUnresolvedDays / month)).toBe(24);
      expect(byId.get("deletion_requests")?.deletion).toMatch(new RegExp(`within ${retentionPeriods.deletionRequestTargetDays} days`));
      expect(byId.get("deletion_requests")?.deletion).toMatch(new RegExp(`within ${retentionPeriods.deletionRequestMaxDays} days`));
      expect(byId.get("backups")?.keptFor).toBe(`${retentionPeriods.backupDays} days`);
    });

    it("AI versions: the chosen one with the book, the others 30 days after they were made or taken out (SS-86)", () => {
      expect(byId.get("ai_versions")?.keptFor).toMatch(new RegExp(`${retentionPeriods.aiVersionUnchosenDays} days after`));
      expect(byId.get("ai_versions")?.keptFor).toMatch(/as long as the book/);
      expect(byId.get("ai_versions")?.data).toMatch(/original drawing is always kept/);
    });

    it("AI gateway request logs: details for 30 days, enforced by a job (SS-168)", () => {
      expect(byId.get("ai_request_logs")?.keptFor).toMatch(new RegExp(`request details for ${retentionPeriods.aiGatewayLogDays} days`));
      expect(byId.get("ai_request_logs")?.notEnforcedByJob).toBeUndefined();
    });

    it("live editing: bounded snapshots, deleted with the book (SS-121)", () => {
      expect(byId.get("live_editing")?.keptFor).toMatch(new RegExp(`only the ${retentionPeriods.bookRoomSnapshots} most recent versions`));
      expect(byId.get("live_editing")?.deletion).toMatch(/Deleted with the book/);
      expect(retentionPeriods.bookRoomSnapshots).toBeGreaterThan(0);
      expect(retentionPeriods.bookRoomSnapshotMinutes).toBeGreaterThan(0);
    });

    it("page versions: 90 days, the 20 most recent per page, deleted with the page (SS-76)", () => {
      const row = byId.get("page_versions");
      expect(row?.notEnforcedByJob).toBeUndefined();
      expect(row?.keptFor).toMatch(new RegExp(`${retentionPeriods.pageVersionDays} days after each was saved`));
      expect(row?.keptFor).toMatch(new RegExp(`only the ${retentionPeriods.pageVersionsPerPage} most recent of each page`));
      expect(row?.deletion).toMatch(/with the page, the book or the child/);
      expect(retentionPeriods.pageVersionEditMinutes).toBeGreaterThan(0);
      expect(retentionPeriods.pageVersionsPerPage).toBeGreaterThan(1);
    });

    it("download ZIPs: deleted after the download, or after 24 hours (SS-166)", () => {
      expect(byId.get("data_exports")?.keptFor).toMatch(new RegExp(`never more than ${retentionPeriods.dataExportHours} hours`));
      expect(byId.get("data_exports")?.deletion).toMatch(new RegExp(`after ${retentionPeriods.dataExportHours} hours`));
      expect(byId.get("data_exports")?.deletion).toMatch(/as soon as your download finishes/);
      // The hourly clean-up deletes an expired ZIP within the posted maximum.
      expect(retentionPeriods.dataExportSweepHours).toBeGreaterThan(0);
      expect(retentionPeriods.dataExportSweepHours).toBeLessThan(retentionPeriods.dataExportHours);
    });

    it("every warning comes at least the minimum warning period before its deletion", () => {
      expect(retentionPeriods.untouchedDraftDays - retentionPeriods.untouchedDraftWarningDays).toBeGreaterThanOrEqual(minimumWarningDays);
      expect(Math.min(...retentionPeriods.inactiveAccountWarningDaysBefore)).toBeGreaterThanOrEqual(minimumWarningDays);
      expect(daysToMs(1)).toBe(86_400_000);
    });

    it("rows no job enforces say why, and rows a job enforces don't", () => {
      for (const row of retentionSchedule) {
        if (row.notEnforcedByJob !== undefined) expect(row.notEnforcedByJob.trim().length, row.id).toBeGreaterThan(20);
      }
    });
  });
});

// SS-171: the internal schedule for staff sign-in records. Not shown to parents.
describe("the staff retention schedule (SS-171)", () => {
  it("has unique ids, distinct from the children's schedule, and fills every column", () => {
    const ids = staffRetentionSchedule.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(retentionSchedule.map((row) => row.id)).not.toContain(id);
    for (const row of staffRetentionSchedule) {
      expect(row.data.trim().length, row.id).toBeGreaterThan(0);
      expect(`${row.keptFor} ${row.deletion}`, row.id).not.toMatch(/indefinite|forever|permanent/i);
    }
  });

  it("matches the periods the code reads", () => {
    const byId = new Map(staffRetentionSchedule.map((row) => [row.id, row]));
    expect(byId.get("staff_sessions")?.keptFor).toMatch(new RegExp(`session ${staffAuthPeriods.sessionHours} hours`));
    expect(byId.get("staff_sessions")?.keptFor).toMatch(new RegExp(`challenge ${staffAuthPeriods.challengeMinutes} minutes`));
    expect(byId.get("staff_sessions")?.keptFor).toMatch(new RegExp(`link ${staffAuthPeriods.enrollmentHours} hours`));
    expect(byId.get("staff_accounts")?.deletion).toMatch(new RegExp(`${staffAuthPeriods.inactiveAccountDays} days after`));
    expect(byId.get("staff_sign_in_audit")?.keptFor).toBe("1 year");
    expect(staffAuthPeriods.auditEventDays).toBe(365);
    expect(byId.get("staff_view_trail")?.keptFor).toBe("1 year after the view ended");
    expect(staffAuthPeriods.staffViewTrailDays).toBe(365);
  });

  it("never stores an IP address, password or code in the audit trail", () => {
    expect(staffRetentionSchedule.find((row) => row.id === "staff_sign_in_audit")?.data).toMatch(/no IP address, password or code/);
  });
});

// SS-180: parents' own records at the email provider. Parent-only, so not in
// the children's schedule (the direct notice). Interim, pending attorney review.
describe("the parent record schedule (SS-180)", () => {
  const month = 365 / 12;

  it("has unique ids, distinct from the other schedules, and fills every column", () => {
    const ids = parentRecordSchedule.map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    const others = [...retentionSchedule, ...staffRetentionSchedule].map((row) => row.id);
    for (const id of ids) expect(others).not.toContain(id);
    for (const row of parentRecordSchedule) {
      expect(row.data.trim().length, row.id).toBeGreaterThan(0);
      expect(`${row.keptFor} ${row.deletion}`, row.id).not.toMatch(/indefinite|forever|permanent/i);
    }
  });

  it("deletes Plunk contacts 24 months after the last email, or after the account is deleted (owner decision)", () => {
    const row = parentRecordSchedule.find((r) => r.id === "parent_email_contacts");
    expect(row?.keptFor).toMatch(/24 months after the last email/);
    expect(row?.keptFor).toMatch(/delete your account/);
    expect(row?.data).toMatch(/Never anything about your children/);
    expect(row?.notEnforcedByJob).toBeUndefined();
    expect(retentionPeriods.emailContactIdleDays).toBe(730);
    expect(Math.round(retentionPeriods.emailContactIdleDays / month)).toBe(24);
  });
});

// SS-165: deleting the whole account. What it keeps is listed, each with its
// period, and the plain-language row agrees with the periods the jobs read.
describe("deleting the whole account (SS-165)", () => {
  const byId = new Map(retentionSchedule.map((row) => [row.id, row]));
  const year = 365;

  it("runs at once: no grace period (interim, pending attorney review)", () => {
    expect(accountDeletionGraceDays).toBe(0);
    expect(byId.get("account_deletion")?.keptFor).toMatch(/at once/);
  });

  it("keeps consent records and the audit log 3 years, orders 7 years, matching the schedule rows", () => {
    expect(Math.round(retentionPeriods.closedAccountRecordDays / year)).toBe(3);
    expect(Math.round(retentionPeriods.orderRecordDays / year)).toBe(7);
    expect(byId.get("consent_records")?.keptFor).toMatch(/3 years after/);
    expect(byId.get("account_deletion")?.keptFor).toMatch(/3 years/);
    expect(byId.get("account_deletion")?.keptFor).toMatch(/7 years/);
    const keeps = new Map(accountDeletionKeeps.map((k) => [k.id, k]));
    expect(keeps.get("consent_records")).toMatchObject({ keptFor: "3 years", period: "closedAccountRecordDays" });
    expect(keeps.get("audit_log")).toMatchObject({ keptFor: "3 years", period: "closedAccountRecordDays" });
    expect(keeps.get("orders")).toMatchObject({ keptFor: "7 years after the order", period: "orderRecordDays" });
  });

  it("every kept item says what, for how long and why, holds no child content, and is never indefinite", () => {
    expect(new Set(accountDeletionKeeps.map((k) => k.id)).size).toBe(accountDeletionKeeps.length);
    for (const k of accountDeletionKeeps) {
      expect(k.data.trim().length, k.id).toBeGreaterThan(0);
      expect(k.keptFor.trim().length, k.id).toBeGreaterThan(0);
      expect(k.why.trim().length, k.id).toBeGreaterThan(0);
      expect(`${k.keptFor} ${k.why}`, k.id).not.toMatch(/indefinite|forever|permanent/i);
      expect(k.period === "legal_hold" || k.period in retentionPeriods, k.id).toBe(true);
    }
  });

  it("never hints at a hold on the parent dashboard, where this list is shown", () => {
    for (const k of accountDeletionKeeps) expect(`${k.data} ${k.keptFor} ${k.why}`, k.id).not.toMatch(/hold|report|NCMEC/i);
  });
});

// SS-45: the parent-only waitlist. Parents' addresses, no child information,
// so its own schedule. Interim, pending attorney review.
describe("the waitlist schedule (SS-45)", () => {
  it("has one row, with ids no other schedule uses, and never keeps an address indefinitely", () => {
    const ids = waitlistRetentionSchedule.map((row) => row.id);
    expect(ids).toEqual(["waitlist"]);
    const others = [...retentionSchedule, ...staffRetentionSchedule, ...parentRecordSchedule].map((row) => row.id);
    for (const id of ids) expect(others).not.toContain(id);
    for (const row of waitlistRetentionSchedule) {
      expect(`${row.keptFor} ${row.deletion}`).not.toMatch(/indefinite|forever|permanent/i);
      expect(row.notEnforcedByJob).toBeUndefined();
    }
  });

  it("says what the periods the code reads say: 24 hours, 7 days, 24 months", () => {
    const [row] = waitlistRetentionSchedule;
    expect(waitlistPeriods.confirmLinkHours).toBe(24);
    expect(waitlistPeriods.unconfirmedDays).toBe(7);
    expect(Math.round(waitlistPeriods.confirmedDays / (365 / 12))).toBe(24);
    expect(row?.keptFor).toMatch(/at most 24 months after you confirmed/);
    expect(row?.keptFor).toMatch(/never confirmed: 7 days/);
    expect(row?.data).toMatch(/Never anything about your children/);
  });

  it("doesn't promise instant deletion everywhere: backups take up to 30 days", () => {
    const [row] = waitlistRetentionSchedule;
    expect(row?.deletion).toMatch(/Backups roll off within 30 days/);
    expect(retentionPeriods.backupDays).toBe(30);
  });

  it("limits how many confirmation emails one address can be sent", () => {
    expect(waitlistPeriods.maxConfirmationEmails).toBeGreaterThanOrEqual(2);
    expect(waitlistPeriods.maxConfirmationEmails).toBeLessThanOrEqual(5);
  });
});
