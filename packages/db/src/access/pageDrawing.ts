import { and, eq, isNull, ne, or, sql } from "drizzle-orm";
import { aiVersion, asset, book, page, paperDrawing } from "../schema";
import { authorize } from "./authorize";
import { creditFor } from "./credits";
import { notOnLegalHold } from "./childDeletion";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadPageResource } from "./loaders";
import type { MediaBucket } from "./media/context";
import { purgeQueuedMedia, queueAssetMedia } from "./media/purge";
import { pageSnapshotStatements } from "./pageVersions";

// A page's drawing (SS-73 step 4). The editor exports the drawing as a PNG
// (300 DPI, trim plus bleed), uploads it through a signed URL from
// `createAssetUpload` (which checks VPC and that the actor may add to the
// book), then calls `setPageDrawing` to put it on the page.
//
// The drawing it replaces is kept when page history saves it (SS-76: the
// first save of an editing session saves the page as it was, drawing
// included, in the same batch). Otherwise it is deleted with its R2 object,
// in the same batch, unless the family is on legal hold or something else
// (another page, a saved version) still points at it.

export interface PageDrawingView {
  readonly pageId: string;
  readonly drawingAssetId: string | null;
}

/**
 * Put an uploaded drawing on the page, as `page.update`: whoever may change
 * the page. The asset must be a finished `drawing` upload of the same book,
 * not already on another page and not an AI version's file.
 */
export async function setPageDrawing(ctx: AccessContext, bucket: MediaBucket, pageId: string, assetId: string): Promise<PageDrawingView> {
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.illustrate", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");
  if (typeof assetId !== "string" || assetId.length === 0 || assetId.length > 64) throw new InvalidInputError("assetId");

  const { bookId } = resource.book;
  const familyId = resource.book.family.familyId;
  const [candidate] = await ctx.db
    .select({ kind: asset.kind, status: asset.status })
    .from(asset)
    .where(and(eq(asset.id, assetId), eq(asset.bookId, bookId), eq(asset.familyId, familyId)));
  if (!candidate || candidate.kind !== "drawing" || candidate.status !== "ready") throw new InvalidInputError("assetId");
  const [elsewhere] = await ctx.db
    .select({ id: page.id })
    .from(page)
    .where(and(eq(page.drawingAssetId, assetId), ne(page.id, pageId)));
  if (elsewhere) throw new InvalidInputError("assetId");
  // An AI version's file is never the child's original: it goes in the book
  // only through chooseAiVersion, next to the original (SS-86).
  const [aiOutput] = await ctx.db.select({ id: aiVersion.id }).from(aiVersion).where(eq(aiVersion.assetId, assetId));
  if (aiOutput) throw new InvalidInputError("assetId");
  // SS-74: a paper drawing's files reach a page only by being drawn into its picture in the
  // editor, once image moderation passed them; never as the page's picture directly.
  const [paper] = await ctx.db
    .select({ id: paperDrawing.id })
    .from(paperDrawing)
    .where(or(eq(paperDrawing.originalAssetId, assetId), eq(paperDrawing.cleanedAssetId, assetId), eq(paperDrawing.rawAssetId, assetId)));
  if (paper) throw new InvalidInputError("assetId");

  const [current] = await ctx.db.select({ drawing: page.drawingAssetId }).from(page).where(eq(page.id, pageId));
  if (!current) throw new Error("Page disappeared after authorization");
  const previous = current.drawing !== null && current.drawing !== assetId ? current.drawing : null;

  const now = new Date();
  const requestId = crypto.randomUUID();
  // The old drawing goes only if no page points at it after this change,
  // and the family isn't on legal hold.
  const removable = previous
    ? and(
        eq(asset.id, previous),
        eq(asset.familyId, familyId),
        notOnLegalHold(familyId),
        sql`NOT EXISTS (SELECT 1 FROM page p WHERE p.drawing_asset_id = ${previous} AND p.id <> ${pageId})`,
        sql`NOT EXISTS (SELECT 1 FROM page_version v WHERE v.drawing_asset_id = ${previous})`,
        // SS-107 (code-review, PR #87): a drawing with an open moderation flag
        // stays until a reviewer decides; deleting it would delete the flag too.
        sql`NOT EXISTS (SELECT 1 FROM moderation_flag f WHERE f.asset_id = ${previous} AND f.status = 'open')`,
      )
    : undefined;

  // SS-88: the first picture on the page credits whoever saves it (credits.ts).
  const credit = await creditFor(ctx, bookId, "illustrator");
  const illustrator =
    credit === null
      ? page.illustratorContributorId
      : sql`CASE WHEN ${page.illustratorContributorId} IS NULL OR ${page.drawingAssetId} IS NULL THEN ${credit.contributorId} ELSE ${page.illustratorContributorId} END`;
  const [, , , rows] = await ctx.db.batch([
    // SS-76: the page as it was (its drawing kept with it), when this starts an editing session.
    ...pageSnapshotStatements(ctx.db, pageId, { reason: "edit", changes: sql`p.drawing_asset_id IS NOT ${assetId}` }, now.getTime()),
    // A parent's first role row on the book, or a harmless repeat of the
    // book's edit time below, so the batch keeps one shape.
    credit?.addParent ?? ctx.db.update(book).set({ lastEditedAt: now }).where(eq(book.id, bookId)),
    ctx.db
      .update(page)
      .set({ drawingAssetId: assetId, illustratorContributorId: illustrator, updatedAt: now })
      // Only if the drawing is still the one read above: a racing save wins once.
      .where(and(eq(page.id, pageId), current.drawing === null ? isNull(page.drawingAssetId) : eq(page.drawingAssetId, current.drawing)))
      .returning({ pageId: page.id, drawingAssetId: page.drawingAssetId }),
    ctx.db.update(book).set({ lastEditedAt: now }).where(eq(book.id, bookId)),
    ...(removable
      ? [
          queueAssetMedia(ctx.db, requestId, sql`${removable} AND EXISTS (SELECT 1 FROM page WHERE id = ${pageId} AND drawing_asset_id = ${assetId})`),
          ctx.db.delete(asset).where(and(removable, sql`EXISTS (SELECT 1 FROM page WHERE id = ${pageId} AND drawing_asset_id = ${assetId})`)),
        ]
      : []),
  ]);
  const [row] = rows;
  if (!row) throw new InvalidInputError("drawing_changed");
  if (removable) await purgeQueuedMedia(ctx.db, bucket, requestId);
  return row;
}
