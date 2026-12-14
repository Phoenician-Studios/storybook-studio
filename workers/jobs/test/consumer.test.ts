import { describe, expect, it } from "vitest";
import { runJobBatch } from "../src/consumer";
import { JobNotImplementedError } from "../src/errors";
import { batch, env, memoryLogger, message, printRenderBody } from "./helpers";

const queue = "storybook-studio-local-print-render";

describe("job consumer", () => {
  it("runs the handler on a valid message and acks it", async () => {
    const log = memoryLogger();
    const m = message(printRenderBody());
    const seen: unknown[] = [];
    await runJobBatch("print-render", batch(queue, [m]), async (job) => void seen.push(job), env(), log);
    expect(seen).toEqual([printRenderBody()]);
    expect(m.acked).toBe(true);
    expect(m.retried).toBeNull();
    expect(log.entries.map((e) => e.event)).toEqual(["job.completed"]);
  });

  it("acks an invalid message without running the handler, alerts, and doesn't log the body", async () => {
    const log = memoryLogger();
    const m = message({ ...printRenderBody(), storyText: "Mia and the dragon" });
    let ran = false;
    await runJobBatch("print-render", batch(queue, [m]), async () => void (ran = true), env(), log);
    expect(ran).toBe(false);
    expect(m.acked).toBe(true);
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0]).toMatchObject({ level: "error", event: "job.rejected", fields: { alert: true, reason: "invalid_message" } });
    expect(JSON.stringify(log.entries)).not.toContain("dragon");
  });

  it("retries a failed message with backoff and logs only the error class", async () => {
    const log = memoryLogger();
    const m = message(printRenderBody(), 2);
    await runJobBatch(
      "print-render",
      batch(queue, [m]),
      async () => {
        throw new Error("vendor said: child name Mia");
      },
      env(),
      log,
    );
    expect(m.acked).toBe(false);
    expect(m.retried).toEqual({ delaySeconds: 120 });
    expect(log.entries[0]).toMatchObject({ level: "warn", event: "job.retry", fields: { error: "Error", attempt: 2 } });
    expect(JSON.stringify(log.entries)).not.toContain("Mia");
  });

  it("marks the last attempt as going to the dead-letter queue", async () => {
    const log = memoryLogger();
    const m = message(printRenderBody(), 4); // print-render: maxRetries 3
    await runJobBatch(
      "print-render",
      batch(queue, [m]),
      async (job) => {
        throw new JobNotImplementedError(job.kind);
      },
      env(),
      log,
    );
    expect(m.retried).not.toBeNull();
    expect(log.entries[0]).toMatchObject({ event: "job.failed_to_dead_letter", fields: { error: "JobNotImplementedError" } });
  });

  it("acks and retries messages in a batch independently", async () => {
    const log = memoryLogger();
    const ok = message(printRenderBody(), 1, "ok");
    const bad = message(printRenderBody(), 1, "bad");
    let calls = 0;
    await runJobBatch(
      "print-render",
      batch(queue, [ok, bad]),
      async () => {
        calls += 1;
        if (calls === 2) throw new Error("boom");
      },
      env(),
      log,
    );
    expect(ok.acked).toBe(true);
    expect(bad.acked).toBe(false);
    expect(bad.retried).toEqual({ delaySeconds: 60 });
  });
});
