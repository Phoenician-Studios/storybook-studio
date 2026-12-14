import { recordRetentionMetric } from "@storybook-studio/observability";
import { errorName, type Logger } from "../log";
import type { CronEvent, Env } from "../runtime";
import { dataExportsRule } from "./retention";

// The hourly clean-up of the parents' download ZIPs (SS-166). A ZIP expires
// 23 hours after it was made (`retentionPeriods.dataExportHours` less
// `dataExportSweepHours`); this runs every hour, so an expired ZIP is gone
// within the posted 24 hours even if the parent never downloaded it. It runs
// the same rule as the nightly sweep (`dataExportsRule`: the retention system
// actor, `retention.purgeDataExports`, legal holds skipped), straight from
// the cron: one small, idempotent query, so it needs no queue. A failure is
// logged at error level with `alert: true` and rethrown, so the scheduled run
// fails and Workers Issues reports it; the next hour retries it.

export async function handleDataExportCron(event: CronEvent, env: Env, log: Logger): Promise<void> {
  try {
    const result = await dataExportsRule.run({ env, log, attempt: 1 });
    log.log("info", "retention.data_exports.completed", { deleted: result.deleted, held: result.held ?? 0, scheduledTime: new Date(event.scheduledTime).toISOString() });
    recordRetentionMetric(env.RETENTION_METRICS, env.APP_ENV, { rule: dataExportsRule.name, outcome: "completed", deleted: result.deleted, warned: 0, held: result.held ?? 0, pending: 0 }, log);
  } catch (error) {
    log.log("error", "retention.data_exports.failed", { error: errorName(error), alert: true });
    recordRetentionMetric(env.RETENTION_METRICS, env.APP_ENV, { rule: dataExportsRule.name, outcome: "failed", deleted: 0, warned: 0, held: 0, pending: 0 }, log);
    throw error;
  }
}
