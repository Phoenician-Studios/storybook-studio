import { describe, expect, it } from "vitest";
import { createRetentionHandler, RetentionRuleFailedError, retentionRules, type RetentionRule } from "../src/handlers/retention";
import { handleCron, UnknownCronError } from "../src/handlers/retention-cron";
import { retentionJob } from "../src/messages";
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

  it("runs the withdrawal deletions, the reminders, the media purge (SS-66) and the AI rate-limit windows (SS-34), in that order; SS-115 adds the rest", () => {
    expect(retentionRules.map((r) => r.name)).toEqual(["withdrawal-deletions", "withdrawal-reminders", "deleted-media", "ai-quota-windows"]);
  });

  it("completes with no rules", async () => {
    const c = ctx();
    await createRetentionHandler([])(job, c);
    expect(c.log.entries).toEqual([expect.objectContaining({ event: "retention.sweep.completed", fields: expect.objectContaining({ rules: 0, failed: 0 }) })]);
  });

  it("runs every rule and totals the deletions", async () => {
    const rules: RetentionRule[] = [
      { name: "a", run: async () => ({ deleted: 2 }) },
      { name: "b", run: async () => ({ deleted: 3 }) },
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
        run: async () => {
          ran.push("broken");
          throw new Error("D1 timeout");
        },
      },
      {
        name: "ok",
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
});
