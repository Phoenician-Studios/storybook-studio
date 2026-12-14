import { describe, expect, it } from "vitest";
import { createLogger, type LogSink } from "../src";

function recorder(): LogSink & { lines: { level: string; line: string }[] } {
  const lines: { level: string; line: string }[] = [];
  return {
    lines,
    log: (line) => lines.push({ level: "info", line }),
    warn: (line) => lines.push({ level: "warn", line }),
    error: (line) => lines.push({ level: "error", line }),
  };
}

describe("createLogger", () => {
  it("writes one scrubbed JSON object per line, at the right console level", () => {
    const sink = recorder();
    const log = createLogger(sink, { worker: "jobs" });
    log.log("error", "job.failed", { jobId: "job-1", email: "parent.one@example.test", alert: true });
    log.log("warn", "slow");
    log.log("info", "ok");
    expect(sink.lines.map((l) => l.level)).toEqual(["error", "warn", "info"]);
    const first = JSON.parse(sink.lines[0]?.line ?? "{}") as Record<string, unknown>;
    expect(first).toEqual({ worker: "jobs", jobId: "job-1", email: "[redacted]", alert: true, level: "error", event: "job.failed" });
  });

  it("can't be tricked into overriding the level or event by a field", () => {
    const sink = recorder();
    createLogger(sink).log("info", "ok", { level: "error", event: "fake" });
    const line = JSON.parse(sink.lines[0]?.line ?? "{}") as Record<string, unknown>;
    expect(line.level).toBe("info");
    expect(line.event).toBe("ok");
  });

  it("scrubs the event name too", () => {
    const sink = recorder();
    createLogger(sink).log("info", "signup parent.one@example.test");
    expect(sink.lines[0]?.line).not.toContain("example.test");
  });
});
