import type { SystemActor } from "@storybook-studio/policy";
import { backupDatabase, createD1ExportClient, createDatabase, type BackupContext, type D1Client, type D1ExportClient } from "@storybook-studio/db/access";
import { errorName, type Logger } from "../log";
import type { CronEvent, Env } from "../runtime";

// The nightly database backup (SS-35). Runs after the retention sweep has
// been enqueued (src/queues.ts), so data deleted that night is not carried
// into the new export. It acts as the backup system actor, which the policy
// confines to `database.backup`, and goes through @storybook-studio/db/access
// like every other data access. Runbook: docs/backups.md.
//
// Any failure (not configured, export refused, download or store failed)
// is logged at error level with `alert: true` and rethrown, so the scheduled
// run fails and Workers Issues reports it too. Nothing is retried tonight;
// D1 Time Travel still covers the gap.

const backupJob: SystemActor = { kind: "system", job: "backup" };

function exporterFor(env: Env): D1ExportClient | null {
  if (!env.D1_EXPORT_API_TOKEN || !env.CF_ACCOUNT_ID || !env.D1_DATABASE_ID) return null;
  return createD1ExportClient({ accountId: env.CF_ACCOUNT_ID, databaseId: env.D1_DATABASE_ID, apiToken: env.D1_EXPORT_API_TOKEN, fetch });
}

/** The rows of the published retention schedule (packages/policy) the backup job enforces: exports older than 30 days are deleted each night (SS-35). */
export const backupEnforces: readonly string[] = ["backups"];

export async function handleBackupCron(event: CronEvent, env: Env, log: Logger, deps: { readonly fetch?: typeof fetch; readonly exporter?: D1ExportClient | null } = {}): Promise<void> {
  // The binding is the Workers D1Database; runtime.ts types it opaquely.
  const ctx = { db: createDatabase(env.DB as D1Client), actor: backupJob };
  const backup: BackupContext = {
    bucket: env.BACKUPS,
    exporter: deps.exporter === undefined ? exporterFor(env) : deps.exporter,
    fetch: deps.fetch ?? fetch,
  };
  try {
    const result = await backupDatabase(ctx, backup);
    log.log("info", "backup.completed", { key: result.key, bytes: result.bytes, deleted: result.deleted, scheduledTime: new Date(event.scheduledTime).toISOString() });
  } catch (error) {
    log.log("error", "backup.failed", { error: errorName(error), alert: true });
    throw error;
  }
}
