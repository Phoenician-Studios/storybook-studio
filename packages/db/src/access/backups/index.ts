import type { AccessContext } from "../context";
import { authorize } from "../authorize";
import { BackupExportError, BackupNotConfiguredError } from "./errors";
import type { D1ExportClient } from "./export-client";

// Nightly database backups (SS-35): a full D1 export, stored in the
// environment's private backups bucket, kept for `backupRetentionDays` and
// then deleted. Only the backup job may run it (`database.backup` in the
// policy). D1 Time Travel (point-in-time restore, 30 days) is the first line
// of recovery; these exports are the second. Runbook: docs/backups.md.
//
// Backups hold every family's data, so they follow the retention rules too:
// nothing is kept past the window, and a restore must re-apply the deletions
// made since the backup was taken (docs/backups.md, SS-115).

export { BackupExportError, BackupNotConfiguredError } from "./errors";
export { createD1ExportClient, type D1Export, type D1ExportClient, type D1ExportClientOptions } from "./export-client";

/** Days a backup export is kept. Matches D1 Time Travel's 30-day window. */
export const backupRetentionDays = 30;
const dayMs = 86_400_000;

/** Every backup object lives under this prefix; the bucket's lifecycle rule matches it. */
export const backupPrefix = "d1/";

/** The subset of the Workers R2 binding the backup uses. */
export interface BackupBucket {
  put(
    key: string,
    value: ReadableStream | ArrayBuffer,
    options: {
      readonly httpMetadata: { readonly contentType: string };
      readonly customMetadata: Readonly<Record<string, string>>;
    },
  ): Promise<object | null>;
  list(options: { readonly prefix: string; readonly cursor?: string; readonly limit?: number }): Promise<{
    readonly objects: readonly { readonly key: string; readonly uploaded: Date }[];
    readonly truncated: boolean;
    readonly cursor?: string;
  }>;
  delete(keys: string | string[]): Promise<void>;
}

export interface BackupContext {
  readonly bucket: BackupBucket;
  /** Null when D1_EXPORT_API_TOKEN or the account ID isn't set: the backup fails closed. */
  readonly exporter: D1ExportClient | null;
  /** Downloads the export from its signed URL. */
  readonly fetch: typeof fetch;
  readonly now?: () => number;
}

export interface BackupResult {
  /** The new object's key (a timestamp, no IDs). */
  readonly key: string;
  readonly bytes: number;
  /** Expired backups deleted before this one was taken. */
  readonly deleted: number;
}

/** The object key for a backup taken at `at`: d1/2026-12-14T09-41-00-000Z.sql. */
export function backupKey(at: number): string {
  return `${backupPrefix}${new Date(at).toISOString().replace(/[:.]/g, "-")}.sql`;
}

/**
 * Delete every backup older than the retention window. Runs before each new
 * export, so retention is enforced even on nights the export fails. The
 * bucket's lifecycle rule (same prefix, same age) is the backstop.
 */
export async function pruneDatabaseBackups(ctx: AccessContext, backup: BackupContext): Promise<number> {
  await authorize(ctx, "database.backup", { type: "database" }, { type: "database", id: null });
  const cutoff = (backup.now ? backup.now() : Date.now()) - backupRetentionDays * dayMs;
  let deleted = 0;
  let cursor: string | undefined;
  do {
    const page = await backup.bucket.list({ prefix: backupPrefix, cursor, limit: 1000 });
    const expired = page.objects.filter((o) => o.uploaded.getTime() < cutoff).map((o) => o.key);
    if (expired.length > 0) {
      await backup.bucket.delete(expired);
      deleted += expired.length;
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
  return deleted;
}

/**
 * Export the whole database to the backups bucket. Only the backup job may
 * (`database.backup`). Throws a typed error on any failure, so the cron run
 * fails and alerts; it never stores a partial dump under a final key.
 */
export async function backupDatabase(ctx: AccessContext, backup: BackupContext): Promise<BackupResult> {
  await authorize(ctx, "database.backup", { type: "database" }, { type: "database", id: null });
  const deleted = await pruneDatabaseBackups(ctx, backup);
  if (backup.exporter === null) throw new BackupNotConfiguredError();

  const started = backup.now ? backup.now() : Date.now();
  const dump = await backup.exporter.exportDatabase();

  let response: Response;
  try {
    response = await backup.fetch(dump.signedUrl);
  } catch {
    throw new BackupExportError("download");
  }
  if (!response.ok || response.body === null) throw new BackupExportError("download");

  // Stream when the length is known (R2 needs it); otherwise buffer.
  const length = Number(response.headers.get("content-length"));
  const value: ReadableStream | ArrayBuffer = Number.isInteger(length) && length > 0 ? response.body : await response.arrayBuffer();
  const bytes = value instanceof ArrayBuffer ? value.byteLength : length;
  if (bytes === 0) throw new BackupExportError("download");

  const key = backupKey(started);
  const stored = await backup.bucket.put(key, value, {
    httpMetadata: { contentType: "application/sql" },
    customMetadata: { atBookmark: dump.atBookmark, takenAt: new Date(started).toISOString(), retentionDays: String(backupRetentionDays) },
  });
  if (stored === null) throw new BackupExportError("store");
  return { key, bytes, deleted };
}
