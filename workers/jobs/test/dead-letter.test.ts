import { describe, expect, it } from "vitest";
import { handleDeadLetters } from "../src/handlers/dead-letter";
import { batch, ids, memoryLogger, message, printRenderBody } from "./helpers";

const dlq = "storybook-studio-staging-print-render-dlq";

describe("dead-letter alert", () => {
  it("raises an error-level alert with the job's IDs and acks the message", async () => {
    const log = memoryLogger();
    const m = message(printRenderBody(), 4);
    await handleDeadLetters("print-render", batch(dlq, [m]), log);
    expect(m.acked).toBe(true);
    expect(log.entries).toHaveLength(1);
    const [entry] = log.entries;
    expect(entry).toMatchObject({
      level: "error",
      event: "job.dead_lettered",
      fields: { alert: true, sourceQueue: "print-render", queue: dlq, attempts: 4, valid: true },
    });
    expect(entry?.fields.job).toMatchObject({ jobId: ids.job, printJobId: ids.printJob });
  });

  it("alerts on an invalid envelope without logging its contents", async () => {
    const log = memoryLogger();
    const m = message({ note: "Mia lives on Elm Street" });
    await handleDeadLetters("print-render", batch(dlq, [m]), log);
    expect(m.acked).toBe(true);
    expect(log.entries[0]).toMatchObject({ level: "error", event: "job.dead_lettered", fields: { valid: false } });
    expect(JSON.stringify(log.entries)).not.toContain("Elm");
  });

  it("alerts once per message", async () => {
    const log = memoryLogger();
    await handleDeadLetters("print-render", batch(dlq, [message(printRenderBody(), 4, "a"), message(printRenderBody(), 4, "b")]), log);
    expect(log.entries.filter((e) => e.event === "job.dead_lettered")).toHaveLength(2);
  });
});
