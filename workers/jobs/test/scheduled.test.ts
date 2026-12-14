import { describe, expect, it } from "vitest";
import { cronTasksAt, hourlyCron, type CronTask } from "../src/queues";
import { runScheduled, UnknownCronError, type CronTaskHandler } from "../src/scheduled";
import { env, memoryLogger } from "./helpers";

const at = (hour: number) => Date.UTC(2026, 11, 14, hour, 17);

function recording(fail: readonly CronTask[] = []) {
  const ran: CronTask[] = [];
  const make = (task: CronTask): CronTaskHandler => async () => {
    ran.push(task);
    if (fail.includes(task)) throw new Error(`${task} failed`);
  };
  return { ran, handlers: { retention: make("retention"), backup: make("backup"), "data-exports": make("data-exports") } };
}

describe("cronTasksAt", () => {
  it("runs the retention sweep only in the 08:00 UTC hour", () => {
    expect(cronTasksAt(at(8))).toEqual(["retention", "data-exports"]);
  });

  it("runs the backup only in the 09:00 UTC hour", () => {
    expect(cronTasksAt(at(9))).toEqual(["backup", "data-exports"]);
  });

  it("runs the ZIP clean-up every hour, and nothing else outside those hours", () => {
    for (let hour = 0; hour < 24; hour++) {
      if (hour === 8 || hour === 9) continue;
      expect(cronTasksAt(at(hour))).toEqual(["data-exports"]);
    }
  });
});

describe("runScheduled", () => {
  it("fails loudly on a schedule it doesn't know, and runs nothing", async () => {
    const { ran, handlers } = recording();
    const log = memoryLogger();
    await expect(runScheduled({ cron: "* * * * *", scheduledTime: at(8) }, env(), log, handlers)).rejects.toBeInstanceOf(UnknownCronError);
    expect(ran).toEqual([]);
    expect(log.entries[0]).toMatchObject({ level: "error", event: "cron.unknown" });
  });

  it("runs the jobs due in the hour, in order", async () => {
    const { ran, handlers } = recording();
    await runScheduled({ cron: hourlyCron, scheduledTime: at(9) }, env(), memoryLogger(), handlers);
    expect(ran).toEqual(["backup", "data-exports"]);
  });

  it("a failed job doesn't skip the next one, and its error fails the run", async () => {
    const { ran, handlers } = recording(["backup"]);
    await expect(runScheduled({ cron: hourlyCron, scheduledTime: at(9) }, env(), memoryLogger(), handlers)).rejects.toThrow("backup failed");
    expect(ran).toEqual(["backup", "data-exports"]);
  });

  it("several failures fail the run with all of them", async () => {
    const { ran, handlers } = recording(["retention", "data-exports"]);
    const run = runScheduled({ cron: hourlyCron, scheduledTime: at(8) }, env(), memoryLogger(), handlers);
    await expect(run).rejects.toBeInstanceOf(AggregateError);
    await run.catch((error: unknown) => {
      expect(error instanceof AggregateError && error.errors).toHaveLength(2);
    });
    expect(ran).toEqual(["retention", "data-exports"]);
  });
});
