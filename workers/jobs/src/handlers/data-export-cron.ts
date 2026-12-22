import { recordRetentionMetric } from "@storybook-studio/observability";
import { errorName, type Logger } from "../log";
import type { CronEvent, Env } from "../runtime";
import { bookPdfsRule, dataExportsRule, shareLinksRule, type RetentionRule } from "./retention";

// The hourly clean-up of what parents download (SS-166, SS-104): the
// download ZIPs and the screen PDFs of books. Each expires 23 hours after it
// was made (`retentionPeriods.dataExportHours` and `bookPdfHours` less
// `dataExportSweepHours`); this runs every hour, so an expired one is gone
// within the posted 24 hours even if the parent never downloaded it. It runs
// the same rules as the nightly sweep (`dataExportsRule`, `bookPdfsRule` and,
// for the records of family share links that no longer work (SS-103), `shareLinksRule`:
// the retention system actor, legal holds skipped), straight from the cron:
// small, idempotent queries, so it needs no queue. Each rule runs even if the
// other failed. A failure is logged at error level with `alert: true` and
// rethrown, so the scheduled run fails and Workers Issues reports it; the
// next hour retries it.

const hourlyRules: readonly { readonly rule: RetentionRule; readonly event: string }[] = [
  { rule: dataExportsRule, event: "retention.data_exports" },
  { rule: bookPdfsRule, event: "retention.book_pdfs" },
  { rule: shareLinksRule, event: "retention.share_links" },
];

export async function handleDataExportCron(event: CronEvent, env: Env, log: Logger): Promise<void> {
  let failure: unknown = null;
  for (const { rule, event: name } of hourlyRules) {
    try {
      const result = await rule.run({ env, log, attempt: 1 });
      log.log("info", `${name}.completed`, { deleted: result.deleted, held: result.held ?? 0, scheduledTime: new Date(event.scheduledTime).toISOString() });
      recordRetentionMetric(env.RETENTION_METRICS, env.APP_ENV, { rule: rule.name, outcome: "completed", deleted: result.deleted, warned: 0, held: result.held ?? 0, pending: 0 }, log);
    } catch (error) {
      log.log("error", `${name}.failed`, { error: errorName(error), alert: true });
      recordRetentionMetric(env.RETENTION_METRICS, env.APP_ENV, { rule: rule.name, outcome: "failed", deleted: 0, warned: 0, held: 0, pending: 0 }, log);
      failure ??= error;
    }
  }
  if (failure !== null) throw failure;
}
