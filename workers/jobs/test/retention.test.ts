import { describe, expect, it } from "vitest";
import { createRetentionHandler, RetentionRuleFailedError, retentionRules, type RetentionRule } from "../src/handlers/retention";
import { handleCron, UnknownCronError } from "../src/handlers/retention-cron";
import { backupEnforces } from "../src/handlers/backup-cron";
import { retentionJob } from "../src/messages";
import { retentionSchedule, staffRetentionSchedule } from "@storybook-studio/policy";
import { retentionCron } from "../src/queues";
import { env, fakeQueue, memoryLogger, retentionBody } from "./helpers";

const job = retentionJob.parse(retentionBody());

describe("nightly retention cron", () => {
  it("enqueues one valid retention sweep", async () => {
    const queue = fakeQueue();
    const log = memoryLogger();
    await handleCron({ cron: retentionCron, scheduledTime: Date.parse("2026-12-02T08:17:00.000Z") }, env(queue), log);
    expect(queue.sent).toHaveLength(1);
    const sent = retentionJob.parse(queue.sent[0]);
    expect(sent.scheduledTime).toBe("2026-12-02T08:17:00.000Z");
    expect(log.entries.map((e) => e.event)).toEqual(["retention.sweep.enqueued"]);
  });

  it("fails loudly on a schedule it doesn't know", async () => {
    const queue = fakeQueue();
    const log = memoryLogger();
    await expect(handleCron({ cron: "* * * * *", scheduledTime: 0 }, env(queue), log)).rejects.toBeInstanceOf(UnknownCronError);
    expect(queue.sent).toEqual([]);
    expect(log.entries[0]).toMatchObject({ level: "error", event: "cron.unknown" });
  });

  it("fails the run when the queue send fails", async () => {
    const broken = { send: async () => Promise.reject(new Error("queue unavailable")) };
    await expect(handleCron({ cron: retentionCron, scheduledTime: 0 }, env(broken), memoryLogger())).rejects.toThrow();
  });
});

describe("retention sweep", () => {
  const ctx = () => ({ env: env(), log: memoryLogger(), attempt: 1 });

  it("runs every rule in order: expired legal holds, withdrawals, warnings before the deletions that need them, the media purge and the deletion window last", () => {
    expect(retentionRules.map((r) => r.name)).toEqual([
      "legal-hold-expiry",
      "account-deletions",
      "withdrawal-deletions",
      "withdrawal-reminders",
      "retention-warnings",
      "retention-warning-emails",
      "untouched-drafts",
      "inactive-accounts",
      "raw-uploads",
      "narration-off",
      "ai-versions",
      "print-files",
      "moderation-flags",
      "sign-in-records",
      "staff-auth-records",
      "ai-quota-windows",
      "closed-accounts",
      "book-rooms",
      "data-exports",
      "deleted-media",
      "deletion-window",
    ]);
  });

  it("completes with no rules", async () => {
    const c = ctx();
    await createRetentionHandler([])(job, c);
    expect(c.log.entries).toEqual([expect.objectContaining({ event: "retention.sweep.completed", fields: expect.objectContaining({ rules: 0, failed: 0 }) })]);
  });

  it("runs every rule and totals the deletions", async () => {
    const rules: RetentionRule[] = [
      { name: "a", enforces: [], run: async () => ({ deleted: 2 }) },
      { name: "b", enforces: [], run: async () => ({ deleted: 3 }) },
    ];
    const c = ctx();
    await createRetentionHandler(rules)(job, c);
    expect(c.log.entries.at(-1)).toMatchObject({ event: "retention.sweep.completed", fields: { rules: 2, deleted: 5, failed: 0 } });
  });

  it("still runs the other rules when one fails, then fails the sweep so it retries and alerts", async () => {
    const ran: string[] = [];
    const rules: RetentionRule[] = [
      {
        name: "broken",
        enforces: [],
        run: async () => {
          ran.push("broken");
          throw new Error("D1 timeout");
        },
      },
      {
        name: "ok",
        enforces: [],
        run: async () => {
          ran.push("ok");
          return { deleted: 1 };
        },
      },
    ];
    const c = ctx();
    await expect(createRetentionHandler(rules)(job, c)).rejects.toBeInstanceOf(RetentionRuleFailedError);
    expect(ran).toEqual(["broken", "ok"]);
    expect(c.log.entries.find((e) => e.event === "retention.rule.failed")).toMatchObject({ level: "error", fields: { rule: "broken", alert: true } });
  });

  it("sends each rule's counts to Analytics Engine, and a failed rule as failed (SS-115)", async () => {
    const points: unknown[] = [];
    const rules: RetentionRule[] = [
      { name: "ok-rule", enforces: [], run: async () => ({ deleted: 2, warned: 1, held: 3, pending: 4 }) },
      { name: "bad-rule", enforces: [], run: async () => Promise.reject(new Error("synthetic")) },
    ];
    const c = { env: { ...env(), RETENTION_METRICS: { writeDataPoint: (p: unknown) => void points.push(p) } }, log: memoryLogger(), attempt: 1 };
    await expect(createRetentionHandler(rules)(job, c)).rejects.toBeInstanceOf(RetentionRuleFailedError);
    expect(points).toEqual([
      { indexes: ["ok-rule"], blobs: ["retention.rule", "local", "ok-rule", "completed"], doubles: [2, 1, 3, 4] },
      { indexes: ["bad-rule"], blobs: ["retention.rule", "local", "bad-rule", "failed"], doubles: [0, 0, 0, 0] },
    ]);
  });
});

// SS-115: no row of the published schedule can be left unenforced. Every
// row with a time limit has a rule (or the backup job) that names it, or a
// written reason in `notEnforcedByJob`; and no rule names a row that doesn't exist.
describe("every retention row is enforced or says why (SS-115)", () => {
  const enforced = new Set([...retentionRules.flatMap((r) => r.enforces), ...backupEnforces]);
  // SS-171: the internal staff schedule's rows are held to the same rule.
  const rows = [...retentionSchedule, ...staffRetentionSchedule];
  const rowIds = new Set(rows.map((row) => row.id));

  it.each(rows.map((row) => [row.id, row] as const))("%s", (_id, row) => {
    const reason = row.notEnforcedByJob?.trim() ?? "";
    expect(enforced.has(row.id) || reason.length > 0, `${row.id}: no enforcing job and no reason`).toBe(true);
    // A row a job enforces shouldn't also claim no job does.
    expect(enforced.has(row.id) && reason.length > 0, `${row.id}: enforced, yet has notEnforcedByJob`).toBe(false);
  });

  it("rules only name rows that exist", () => {
    expect([...enforced].filter((id) => !rowIds.has(id))).toEqual([]);
  });

  it("every rule enforces at least one row", () => {
    expect(retentionRules.filter((r) => r.enforces.length === 0).map((r) => r.name)).toEqual([]);
  });
});
