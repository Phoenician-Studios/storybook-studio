import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { mediaDeletion } from "../../schema";
import { authorize } from "../authorize";
import type { AccessContext } from "../context";
import type { Database } from "../db";
import type { MediaBucket } from "./context";

// The media deletion queue (SS-66). Deleting a D1 row doesn't delete its R2
// object, and R2 can't join a D1 batch. So a deletion queues the R2 keys of
// the assets it removes (`queueAssetMedia`) in the same batch that deletes
// the rows, then deletes the objects straight away (`purgeQueuedMedia`). If
// R2 fails, the keys stay queued and the nightly retention job
// (`purgeDeletedMedia`) deletes them, failing loudly (and alerting) until it
// can. A queued key names a random object only: no family, child or content.

/**
 * Keys per R2 delete call and per queue-row DELETE. R2 takes up to 1,000;
 * D1 binds at most 100 parameters per statement.
 */
const deleteChunk = 100;

/** Most chunks one nightly run works through (100 keys each). The rest wait for the next night. */
const maxNightlyBatches = 500;

/**
 * An INSERT that queues the R2 key of every asset matching `assetCondition`
 * (SQL on the `asset` table), for one `db.batch` with the DELETE of the same
 * assets. Put it first: it must see the rows before they go.
 */
export function queueAssetMedia(db: Database, requestId: string, assetCondition: SQL) {
  const now = Date.now();
  // insert().select() lists every column in schema order (schema/retention.ts).
  return db
    .insert(mediaDeletion)
    .select(sql`SELECT asset.r2_key, ${requestId}, ${now}, asset.family_id FROM asset WHERE ${assetCondition}`)
    .onConflictDoNothing({ target: mediaDeletion.r2Key });
}

/** Queue rows whose family is not on legal hold now (SS-66). A family that no longer exists holds nothing. */
const notHeld = sql`NOT EXISTS (SELECT 1 FROM family f WHERE f.id = ${mediaDeletion.familyId} AND f.legal_hold)`;

async function deleteKeys(db: Database, bucket: MediaBucket, rows: readonly { r2Key: string }[]): Promise<void> {
  for (let i = 0; i < rows.length; i += deleteChunk) {
    const chunk = rows.slice(i, i + deleteChunk);
    // Objects first, then the queue rows: a failure in between leaves the keys
    // queued, and deleting them again is harmless.
    await bucket.delete(chunk.map((row) => row.r2Key));
    await db.delete(mediaDeletion).where(
      inArray(
        mediaDeletion.r2Key,
        chunk.map((row) => row.r2Key),
      ),
    );
  }
}

/**
 * Delete the R2 objects one deletion request queued, right after its batch.
 * Internal to the data-access modules, called only after authorize() allowed
 * that deletion. Never throws: on an R2 failure the keys stay queued for the
 * nightly job. Keys of a family on legal hold are left queued. Returns how
 * many objects are still waiting.
 */
export async function purgeQueuedMedia(db: Database, bucket: MediaBucket, requestId: string): Promise<number> {
  const rows = await db
    .select({ r2Key: mediaDeletion.r2Key })
    .from(mediaDeletion)
    .where(and(eq(mediaDeletion.requestId, requestId), notHeld));
  try {
    await deleteKeys(db, bucket, rows);
  } catch {
    // Left queued for the nightly job.
  }
  const [left] = await db
    .select({ n: sql<number>`count(*)` })
    .from(mediaDeletion)
    .where(eq(mediaDeletion.requestId, requestId));
  return Number(left?.n ?? 0);
}

/**
 * The nightly retention rule for the queue (SS-66): delete every queued R2
 * object, oldest first, and its queue row. Only the retention job may run it
 * (`media.purge`). Skips families on legal hold, whose objects wait until the
 * hold is lifted. Throws on an R2 or D1 failure, so the sweep fails, retries
 * and, in the end, alerts; what was deleted before the failure stays deleted.
 * Returns the number of objects deleted.
 */
export async function purgeDeletedMedia(ctx: AccessContext, bucket: MediaBucket): Promise<number> {
  await authorize(ctx, "media.purge", { type: "database" }, { type: "media_deletion", id: null });
  let deleted = 0;
  for (let batch = 0; batch < maxNightlyBatches; batch++) {
    const rows = await ctx.db
      .select({ r2Key: mediaDeletion.r2Key })
      .from(mediaDeletion)
      // A family on legal hold keeps its queued objects until the hold is lifted.
      .where(notHeld)
      .orderBy(asc(mediaDeletion.requestedAt))
      .limit(deleteChunk);
    if (rows.length === 0) break;
    await deleteKeys(ctx.db, bucket, rows);
    deleted += rows.length;
  }
  return deleted;
}
