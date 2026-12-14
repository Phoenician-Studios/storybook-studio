import { createLogger, errorName as safeErrorName } from "@storybook-studio/observability";

// Structured logs for Workers Logs. One JSON object per line, so the
// dashboard and Monitors can query on `event`. Error level is what Workers
// Issues picks up and alerts on (docs/background-jobs.md, docs/observability.md).
//
// Never log child content, PINs, tokens or personal information (CLAUDE.md).
// Callers pass IDs, counts, queue names and error class names only. Job
// envelopes are safe to log because their schemas allow IDs only (messages.ts).
// On top of that, every line is scrubbed by @storybook-studio/observability
// (SS-35), so a field such as `email` or `token` is redacted even by mistake.

export type LogLevel = "info" | "warn" | "error";

export type LogFields = Readonly<Record<string, string | number | boolean | null | Readonly<Record<string, string | number>>>>;

export interface Logger {
  log(level: LogLevel, event: string, fields?: LogFields): void;
}

export const consoleLogger: Logger = createLogger(console, { worker: "jobs" });

/** A safe description of a thrown value: its class name, never its message. */
export const errorName = safeErrorName;
