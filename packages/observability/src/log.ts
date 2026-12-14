import { scrubFields, scrubString } from "./scrub";

// Structured logs for Workers Logs (SS-35). One JSON object per line, so the
// dashboard, Workers Issues and Monitors can query on `event`. Every field is
// scrubbed first (./scrub.ts). Error level is what Workers Issues picks up and
// alerts on; add `alert: true` to say a person must act (docs/observability.md).
//
// Never log child content, PINs, tokens or personal information (CLAUDE.md).
// Log IDs, counts, queue names and error class names (`errorName`) only.

export type LogLevel = "info" | "warn" | "error";

export interface Logger {
  log(level: LogLevel, event: string, fields?: Readonly<Record<string, unknown>>): void;
}

/** Where lines go. `console` in a Worker; a recorder in tests. */
export interface LogSink {
  log(line: string): void;
  warn(line: string): void;
  error(line: string): void;
}

/** The JSON line for one event, scrubbed. Exposed for tests. */
export function formatLogLine(level: LogLevel, event: string, fields: Readonly<Record<string, unknown>> = {}): string {
  return JSON.stringify({ ...scrubFields(fields), level, event: scrubString(event) });
}

/**
 * A logger that scrubs every line. `base` fields (for example `{ worker:
 * "jobs" }`) are added to each line and scrubbed too.
 */
export function createLogger(sink: LogSink = console, base: Readonly<Record<string, unknown>> = {}): Logger {
  return {
    log(level, event, fields = {}) {
      const line = formatLogLine(level, event, { ...base, ...fields });
      if (level === "error") sink.error(line);
      else if (level === "warn") sink.warn(line);
      else sink.log(line);
    },
  };
}
