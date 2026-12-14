import { describe, expect, it } from "vitest";
import { retentionSchedule } from "../src";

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

  it("keeps AI rate-limit windows at most a day, deleted nightly (SS-34)", async () => {
    const { aiRateLimitRetentionHours } = await import("../src");
    expect(aiRateLimitRetentionHours).toBeLessThanOrEqual(24);
    const row = retentionSchedule.find((r) => r.id === "ai_rate_limits");
    expect(row?.keptFor).toBe("Up to 1 day");
    expect(row?.data).toMatch(/never content/);
  });

  it("deletes raw uploads after processing and narration with its book", () => {
    const byId = new Map(retentionSchedule.map((row) => [row.id, row]));
    expect(byId.get("raw_uploads")?.deletion).toMatch(/24 hours of processing/);
    expect(byId.get("narration")?.deletion).toMatch(/with the book/);
  });
});
