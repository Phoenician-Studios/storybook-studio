import { and, asc, eq, inArray, isNotNull, lte, or, sql, type SQL } from "drizzle-orm";
import { dataExport, mediaDeletion } from "../../schema";
import { authorize } from "../authorize";
import type { AccessContext } from "../context";
import type { Database } from "../db";
import type { MediaBucket } from "../media/context";

// Where the parents' download ZIPs (SS-166) live and how they go: in R2
// under `export/`, one `data_export` row each. A ZIP is deleted as soon as
// its download finishes (`finishDataExport`), with any deletion of the
// family's child data (`dataExportDeletionStatements`, in the same batch),
// and by the nightly retention rule once downloaded or 24 hours old
// (`purgeDataExports`, retention schedule row `data_exports`). Like every
// deletion, none of these deletes anything of a family on legal hold
// (packages/db CLAUDE.md); the ZIP then waits until the hold ends.

/** SQL: the family is not on legal hold (as childDeletion.ts, which imports this module). */
function notOnLegalHold(familyId: string): SQL {
  return sql`NOT COALESCE((SELECT legal_hold FROM family WHERE id = ${familyId}), 1)`;
}

/** Rows per R2 delete call and per DELETE (D1 binds at most 100 parameters). */
const chunk = 100;

/** Most chunks one nightly run works through. The rest wait for the next night. */
const maxNightlyChunks = 50;

/**
 * Statements for one `db.batch` that delete every download ZIP of the
 * family while `guard` holds when the batch runs: their R2 keys queued in
 * `media_deletion` under `requestId` (purge them with `purgeQueuedMedia`
 * after the batch), then the rows. Used when a new ZIP replaces the old one,
 * and by every deletion of a child's or the family's data, since a ZIP holds
 * copies of the children's drawings and recordings.
 */
export function dataExportDeletionStatements(db: Database, familyId: string, requestId: string, guard: SQL) {
  const now = Date.now();
  return [
    // insert().select() lists every column in schema order (schema/retention.ts).
    db
      .insert(mediaDeletion)
      .select(sql`SELECT data_export.r2_key, ${requestId}, ${now}, data_export.family_id FROM data_export WHERE data_export.family_id = ${familyId} AND ${guard}`)
      .onConflictDoNothing({ target: mediaDeletion.r2Key }),
    db.delete(dataExport).where(and(eq(dataExport.familyId, familyId), guard)),
  ] as const;
}

/**
 * After a download has sent every byte: mark the ZIP downloaded, then delete
 * its object and its row, unless the family is on legal hold. Internal: only
 * the download (./download.ts) calls it, after authorize(). Never throws: on
 * a failure the row stays, marked downloaded, and the nightly rule deletes
 * it.
 */
export async function finishDataExport(db: Database, bucket: MediaBucket, row: { readonly id: string; readonly familyId: string; readonly r2Key: string }, now: number): Promise<void> {
  try {
    await db.update(dataExport).set({ downloadedAt: new Date(now) }).where(eq(dataExport.id, row.id));
    const [held] = await db.select({ n: sql<number>`count(*)` }).from(dataExport).where(and(eq(dataExport.id, row.id), sql`NOT ${notOnLegalHold(row.familyId)}`));
    if (Number(held?.n ?? 0) > 0) return;
    // The object first: if the row goes and R2 fails, nothing would find the object again.
    await bucket.delete(row.r2Key);
    await db.delete(dataExport).where(and(eq(dataExport.id, row.id), notOnLegalHold(row.familyId)));
  } catch {
    // Left for the nightly retention rule.
  }
}

/** Rows due for deletion: downloaded, or past their 24 hours. */
function dueAt(now: Date): SQL | undefined {
  return or(isNotNull(dataExport.downloadedAt), lte(dataExport.expiresAt, now));
}

const familyNotHeld = sql`NOT EXISTS (SELECT 1 FROM family f WHERE f.id = ${dataExport.familyId} AND f.legal_hold)`;

export interface DataExportPurgeResult {
  /** ZIPs deleted (object and row). */
  readonly deleted: number;
  /** Due but kept: the family is on legal hold. */
  readonly held: number;
}

/**
 * The nightly retention rule for the download ZIPs (SS-166, schedule row
 * `data_exports`): delete every ZIP that was downloaded or is 24 hours old,
 * object first, then its row. Only the retention job may run it
 * (`retention.purgeDataExports`). Skips families on legal hold. Throws on an
 * R2 or D1 failure, so the sweep fails, retries and alerts; what was deleted
 * before the failure stays deleted.
 */
export async function purgeDataExports(ctx: AccessContext, bucket: MediaBucket, now: Date = new Date()): Promise<DataExportPurgeResult> {
  await authorize(ctx, "retention.purgeDataExports", { type: "database" }, { type: "data_export", id: null });
  let deleted = 0;
  for (let i = 0; i < maxNightlyChunks; i++) {
    const rows = await ctx.db
      .select({ id: dataExport.id, r2Key: dataExport.r2Key })
      .from(dataExport)
      .where(and(dueAt(now), familyNotHeld))
      .orderBy(asc(dataExport.expiresAt))
      .limit(chunk);
    if (rows.length === 0) break;
    await bucket.delete(rows.map((r) => r.r2Key));
    await ctx.db.delete(dataExport).where(
      and(
        inArray(
          dataExport.id,
          rows.map((r) => r.id),
        ),
        familyNotHeld,
      ),
    );
    deleted += rows.length;
  }
  const [held] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(dataExport)
    .where(and(dueAt(now), sql`NOT ${familyNotHeld}`));
  return { deleted, held: Number(held?.n ?? 0) };
}
