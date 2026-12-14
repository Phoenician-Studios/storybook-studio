// Structured logs for Workers Logs. One JSON object per line, so the
// dashboard and Monitors can query on `event`. Error level is what Workers
// Issues picks up and alerts on (docs/background-jobs.md).
//
// Never log child content, PINs, tokens or personal information (CLAUDE.md).
// Callers pass IDs, counts, queue names and error class names only. Job
// envelopes are safe to log because their schemas allow IDs only (messages.ts).

export type LogLevel = "info" | "warn" | "error";

export type LogFields = Readonly<Record<string, string | number | boolean | null | Readonly<Record<string, string | number>>>>;

export interface Logger {
  log(level: LogLevel, event: string, fields?: LogFields): void;
}

export const consoleLogger: Logger = {
  log(level, event, fields = {}) {
    const line = JSON.stringify({ event, ...fields });
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  },
};

/** A safe description of a thrown value: its class name, never its message. */
export function errorName(error: unknown): string {
  if (error instanceof Error) return error.name === "Error" ? error.constructor.name : error.name;
  return typeof error;
}
