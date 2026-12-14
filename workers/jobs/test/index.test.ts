import { describe, expect, it } from "vitest";
import worker, { dispatchBatch, handlers, UnknownQueueError } from "../src/index";
import { UnknownCronError } from "../src/scheduled";
import { batch, env, fakeQueue, memoryLogger, message, printRenderBody, retentionBody } from "./helpers";

describe("jobs Worker", () => {
  it("routes each job queue to its handler", async () => {
    const seen: string[] = [];
    const record = (name: string) => async () => void seen.push(name);
    const fake = { "print-render": record("print-render"), "vendor-submit": record("vendor-submit"), "ai-jobs": record("ai-jobs"), retention: record("retention") };
    await dispatchBatch(batch("storybook-studio-dev-print-render", [message(printRenderBody())]), env(), memoryLogger(), fake);
    await dispatchBatch(batch("storybook-studio-dev-retention", [message(retentionBody())]), env(), memoryLogger(), fake);
    expect(seen).toEqual(["print-render", "retention"]);
  });

  it("routes dead-letter queues to the alert, not the job handler", async () => {
    const log = memoryLogger();
    let ran = false;
    const fake = { ...handlers, "print-render": async () => void (ran = true) };
    await dispatchBatch(batch("storybook-studio-production-print-render-dlq", [message(printRenderBody(), 4)]), env(), log, fake);
    expect(ran).toBe(false);
    expect(log.entries[0]).toMatchObject({ level: "error", event: "job.dead_lettered" });
  });

  it("throws on a queue it doesn't consume, so the batch isn't dropped", async () => {
    const m = message(printRenderBody());
    await expect(dispatchBatch(batch("storybook-studio-dev-jobs", [m]), env(), memoryLogger())).rejects.toBeInstanceOf(UnknownQueueError);
    expect(m.acked).toBe(false);
  });

  it("skeleton handlers retry the job until it dead-letters", async () => {
    const m = message(printRenderBody());
    await dispatchBatch(batch("storybook-studio-dev-print-render", [m]), env(), memoryLogger());
    expect(m.acked).toBe(false);
    expect(m.retried).not.toBeNull();
  });

  // The hourly run itself (with the ZIP clean-up on D1) is in src/index.authz.test.ts.
  it("the scheduled handler refuses a schedule it doesn't know, and enqueues nothing", async () => {
    const queue = fakeQueue();
    await expect(worker.scheduled({ cron: "17 8 * * *", scheduledTime: Date.UTC(2026, 11, 14, 8, 17) }, env(queue))).rejects.toBeInstanceOf(UnknownCronError);
    expect(queue.sent).toHaveLength(0);
  });
});
