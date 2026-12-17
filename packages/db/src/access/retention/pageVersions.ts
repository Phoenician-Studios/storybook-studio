import { daysToMs, retentionPeriods } from "@storybook-studio/policy";
import { eq, sql, type SQL } from "drizzle-orm";
import { asset, family, pageVersion } from "../../schema";
import { authorize } from "../authorize";
import { notOnLegalHold } from "../childDeletion";
import type { AccessContext } from "../context";
import { loadFamilyScope } from "../loaders";
import type { MediaBucket } from "../media/context";
import { purgeQueuedMedia, queueAssetMedia } from "../media/purge";
import type { RetentionPurgeResult } from "./purge";
import { nightlyLimit } from "./shared";

// The `page_versions` row of the retention schedule (SS-76): saved versions of
// a page (`page_version`) and the earlier drawings only they still hold, in D1
// and R2. A version is due `pageVersionDays` after it was saved, or once its
// page has `pageVersionsPerPage` newer ones. A drawing goes only when no page,
// no version that stays, no cover and no AI version uses it.

/** SQL: version `v` (an alias of `page_version`) is due for deletion. */
function dueVersion(v: string, savedBy: number): SQL {
  const alias = sql.raw(v);
  return sql`(${alias}.saved_at <= ${savedBy} OR (SELECT count(*) FROM page_version n WHERE n.page_id = ${alias}.page_id
    AND (n.saved_at > ${alias}.saved_at OR (n.saved_at = ${alias}.saved_at AND n.id > ${alias}.id))) >= ${retentionPeriods.pageVersionsPerPage})`;
}

/**
 * SQL on `asset`: an earlier drawing that only due versions of the family
 * still hold, so it goes with them.
 */
function orphanedDrawing(familyId: string, savedBy: number): SQL {
  return sql`asset.family_id = ${familyId}
    AND asset.id IN (SELECT d.drawing_asset_id FROM page_version d WHERE d.family_id = ${familyId} AND d.drawing_asset_id IS NOT NULL AND ${dueVersion("d", savedBy)})
    AND NOT EXISTS (SELECT 1 FROM page_version k WHERE k.drawing_asset_id = asset.id AND NOT ${dueVersion("k", savedBy)})
    AND NOT EXISTS (SELECT 1 FROM page p WHERE p.drawing_asset_id = asset.id OR p.narration_asset_id = asset.id)
    AND NOT EXISTS (SELECT 1 FROM cover c WHERE c.front_image_asset_id = asset.id OR c.author_image_asset_id = asset.id)
    AND NOT EXISTS (SELECT 1 FROM ai_version a WHERE a.asset_id = asset.id)
    AND ${notOnLegalHold(familyId)}`;
}

/**
 * Delete the page versions that are due (SS-76), with the earlier drawings
 * nothing else uses (rows and R2 objects). Runs per family as the retention
 * job (`retention.purgeFamilyData`), skips and counts families on legal hold,
 * and throws on a D1 error so the sweep fails and alerts.
 */
export async function purgePageVersions(ctx: AccessContext, bucket: MediaBucket, now: number = Date.now()): Promise<RetentionPurgeResult> {
  const savedBy = now - daysToMs(retentionPeriods.pageVersionDays);
  const due = dueVersion("page_version", savedBy);
  const heldRow = await ctx.db.get<{ n: number } | undefined>(
    sql`SELECT count(*) AS n FROM page_version JOIN family f ON f.id = page_version.family_id WHERE ${due} AND f.legal_hold`,
  );
  const families = await ctx.db
    .selectDistinct({ familyId: pageVersion.familyId })
    .from(pageVersion)
    .innerJoin(family, eq(family.id, pageVersion.familyId))
    .where(sql`${due} AND NOT ${family.legalHold}`)
    .limit(nightlyLimit);
  let deleted = 0;
  let filesPending = 0;
  for (const { familyId } of families) {
    const scope = await loadFamilyScope(ctx.db, familyId);
    await authorize(ctx, "retention.purgeFamilyData", { type: "family", family: scope }, { type: "page_version", id: null });
    const countDue = async () =>
      Number((await ctx.db.get<{ n: number } | undefined>(sql`SELECT count(*) AS n FROM page_version WHERE family_id = ${familyId} AND ${due}`))?.n ?? 0);
    const before = await countDue();
    const drawings = orphanedDrawing(familyId, savedBy);
    const requestId = crypto.randomUUID();
    await ctx.db.batch([
      queueAssetMedia(ctx.db, requestId, drawings),
      // Deleting a drawing deletes the versions holding it (ON DELETE CASCADE).
      ctx.db.delete(asset).where(drawings),
      ctx.db.delete(pageVersion).where(sql`${pageVersion.familyId} = ${familyId} AND ${due} AND ${notOnLegalHold(familyId)}`),
    ]);
    // Ranks only move up as versions go, so a version not due before is not due after.
    deleted += before - (await countDue());
    filesPending += await purgeQueuedMedia(ctx.db, bucket, requestId);
  }
  return { deleted, held: Number(heldRow?.n ?? 0), filesPending };
}
