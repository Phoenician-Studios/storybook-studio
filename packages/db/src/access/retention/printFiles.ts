import { daysToMs, retentionPeriods } from "@storybook-studio/policy";
import { eq, sql, type SQL } from "drizzle-orm";
import { asset, family } from "../../schema";
import { authorize } from "../authorize";
import { notOnLegalHold } from "../childDeletion";
import type { AccessContext } from "../context";
import { loadFamilyScope } from "../loaders";
import type { MediaBucket } from "../media/context";
import { purgeQueuedMedia, queueAssetMedia } from "../media/purge";
import type { RetentionPurgeResult } from "./purge";
import { nightlyLimit } from "./shared";

// The print files rule (SS-97, retention row `print_files`): the interior
// and cover PDFs of a print job, deleted with their R2 objects
// `printFileAfterDeliveryDays` after delivery, `printFileAfterShipDays` after
// shipping when no delivery was recorded, and `printFileAfterCancelDays`
// after the job was cancelled or failed. A print file no job points at any
// more (a render replaced it, or a render stopped half way) is deleted after
// a day. Families on legal hold are skipped and counted. INTERIM, pending
// attorney review (Confluence 6750209, SS-115 schedule).

/** A print file nothing points at is kept this long first, so a render in progress never loses its files. */
const orphanGraceMs = daysToMs(1);

/** SQL on `asset`: a print file whose period has run out. */
export function printFileDue(now: number): SQL {
  const deliveredBy = now - daysToMs(retentionPeriods.printFileAfterDeliveryDays);
  const shippedBy = now - daysToMs(retentionPeriods.printFileAfterShipDays);
  const closedBy = now - daysToMs(retentionPeriods.printFileAfterCancelDays);
  const orphanBy = now - orphanGraceMs;
  return sql`asset.kind = 'print_pdf' AND (
    EXISTS (SELECT 1 FROM print_job pj WHERE (pj.pdf_asset_id = asset.id OR pj.cover_pdf_asset_id = asset.id) AND (
      (pj.delivered_at IS NOT NULL AND pj.delivered_at <= ${deliveredBy})
      OR (pj.delivered_at IS NULL AND pj.shipped_at IS NOT NULL AND pj.shipped_at <= ${shippedBy})
      OR (pj.status IN ('cancelled', 'failed') AND pj.updated_at <= ${closedBy})))
    OR (NOT EXISTS (SELECT 1 FROM print_job pj WHERE pj.pdf_asset_id = asset.id OR pj.cover_pdf_asset_id = asset.id)
      AND asset.created_at <= ${orphanBy}))`;
}

/** Delete print files past their period (rows and R2 objects). The retention job only. */
export async function purgeExpiredPrintFiles(ctx: AccessContext, bucket: MediaBucket, now: number = Date.now()): Promise<RetentionPurgeResult> {
  const due = printFileDue(now);
  const heldRow = await ctx.db.get<{ n: number } | undefined>(
    sql`SELECT count(*) AS n FROM asset JOIN family f ON f.id = asset.family_id WHERE ${due} AND f.legal_hold`,
  );
  const families = await ctx.db
    .selectDistinct({ familyId: asset.familyId })
    .from(asset)
    .innerJoin(family, eq(family.id, asset.familyId))
    .where(sql`${due} AND NOT ${family.legalHold}`)
    .limit(nightlyLimit);
  let deleted = 0;
  let filesPending = 0;
  for (const { familyId } of families) {
    const scope = await loadFamilyScope(ctx.db, familyId);
    await authorize(ctx, "retention.purgeFamilyData", { type: "family", family: scope }, { type: "asset", id: null });
    const condition = sql`asset.family_id = ${familyId} AND ${due} AND ${notOnLegalHold(familyId)}`;
    const requestId = crypto.randomUUID();
    const [, removed] = await ctx.db.batch([queueAssetMedia(ctx.db, requestId, condition), ctx.db.delete(asset).where(condition).returning({ id: asset.id })]);
    deleted += removed.length;
    filesPending += await purgeQueuedMedia(ctx.db, bucket, requestId);
  }
  return { deleted, held: Number(heldRow?.n ?? 0), filesPending };
}
