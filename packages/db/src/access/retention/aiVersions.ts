import { eq, sql } from "drizzle-orm";
import { aiVersion, asset, family } from "../../schema";
import { authorize } from "../authorize";
import { notOnLegalHold } from "../childDeletion";
import type { AccessContext } from "../context";
import { loadFamilyScope } from "../loaders";
import type { MediaBucket } from "../media/context";
import { purgeQueuedMedia, queueAssetMedia } from "../media/purge";
import type { RetentionPurgeResult } from "./purge";
import { cutoffs, nightlyLimit } from "./shared";

// The `ai_versions` row of the retention schedule (SS-86): AI versions of a
// page's picture, in D1 (`ai_version`, `asset`) and R2. The child's original
// is never touched here.

/**
 * SQL: the version is due for deletion. Its page or its original is gone
 * (it can never be shown again), or it isn't in the book (not chosen, or
 * made from a drawing the page no longer has) and has been idle for
 * `aiVersionUnchosenDays`.
 */
function dueVersion(idleBy: number) {
  return sql`(${aiVersion.pageId} IS NULL OR ${aiVersion.sourceAssetId} IS NULL
    OR ((${aiVersion.chosenAt} IS NULL OR ${aiVersion.sourceAssetId} IS NOT (SELECT p.drawing_asset_id FROM page p WHERE p.id = ${aiVersion.pageId}))
      AND ${aiVersion.idleSince} <= ${idleBy}))`;
}

/**
 * Delete the AI versions that are due (SS-86): their files (rows and R2
 * objects), which takes the version rows with them. A version whose image has
 * an open moderation flag (SS-107) waits until a reviewer decides. Runs per family as the
 * retention job (`retention.purgeFamilyData`), skips and counts families on
 * legal hold, and throws on a D1 error so the sweep fails and alerts.
 */
export async function purgeIdleAiVersions(ctx: AccessContext, bucket: MediaBucket, now: number = Date.now()): Promise<RetentionPurgeResult> {
  const due = dueVersion(cutoffs(now).aiVersionIdleBy);
  const heldRow = await ctx.db.get<{ n: number } | undefined>(
    sql`SELECT count(*) AS n FROM ai_version JOIN family f ON f.id = ai_version.family_id WHERE ${due} AND f.legal_hold`,
  );
  const families = await ctx.db
    .selectDistinct({ familyId: aiVersion.familyId })
    .from(aiVersion)
    .innerJoin(family, eq(family.id, aiVersion.familyId))
    .where(sql`${due} AND NOT ${family.legalHold}`)
    .limit(nightlyLimit);
  let deleted = 0;
  let filesPending = 0;
  for (const { familyId } of families) {
    const scope = await loadFamilyScope(ctx.db, familyId);
    await authorize(ctx, "retention.purgeFamilyData", { type: "family", family: scope }, { type: "ai_version", id: null });
    const condition = sql`asset.family_id = ${familyId} AND asset.id IN (SELECT ai_version.asset_id FROM ai_version WHERE ai_version.family_id = ${familyId} AND ${due})
      AND ${notOnLegalHold(familyId)}
      AND NOT EXISTS (SELECT 1 FROM moderation_flag f WHERE f.asset_id = asset.id AND f.status = 'open')`;
    const requestId = crypto.randomUUID();
    const [, removed] = await ctx.db.batch([queueAssetMedia(ctx.db, requestId, condition), ctx.db.delete(asset).where(condition).returning({ id: asset.id })]);
    deleted += removed.length;
    filesPending += await purgeQueuedMedia(ctx.db, bucket, requestId);
  }
  return { deleted, held: Number(heldRow?.n ?? 0), filesPending };
}
