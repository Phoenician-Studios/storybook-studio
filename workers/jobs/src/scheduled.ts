import { handleAiGatewayLogsCron } from "./handlers/ai-gateway-logs-cron";
import { handleBackupCron } from "./handlers/backup-cron";
import { handleDataExportCron } from "./handlers/data-export-cron";
import { handleCron } from "./handlers/retention-cron";
import type { Logger } from "./log";
import { cronTasksAt, hourlyCron, type CronTask } from "./queues";
import type { CronEvent, Env } from "./runtime";

// The scheduled() entry (SS-177). The Worker has one Cron Trigger, hourly
// (src/queues.ts); this runs the jobs due in that hour, in order. A job that
// fails doesn't stop the ones after it, so a failed backup can't skip the
// ZIP clean-up. The run still fails afterwards, so Workers Issues reports
// it; each job has already logged its own failure with `alert: true`.

export class UnknownCronError extends Error {
  override name = "UnknownCronError";
}

export type CronTaskHandler = (event: CronEvent, env: Env, log: Logger) => Promise<void>;

export const cronTaskHandlers: Readonly<Record<CronTask, CronTaskHandler>> = {
  retention: handleCron,
  backup: (event, env, log) => handleBackupCron(event, env, log),
  "data-exports": handleDataExportCron,
  "ai-gateway-logs": (event, env, log) => handleAiGatewayLogsCron(event, env, log),
};

export async function runScheduled(event: CronEvent, env: Env, log: Logger, taskHandlers: Readonly<Record<CronTask, CronTaskHandler>> = cronTaskHandlers): Promise<void> {
  if (event.cron !== hourlyCron) {
    log.log("error", "cron.unknown", { cron: event.cron, alert: true });
    throw new UnknownCronError("No handler for this cron schedule");
  }
  const failures: unknown[] = [];
  for (const task of cronTasksAt(event.scheduledTime)) {
    try {
      await taskHandlers[task](event, env, log);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Several scheduled jobs failed");
}
