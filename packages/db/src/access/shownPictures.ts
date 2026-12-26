import { layoutHasPicture, type LayoutId } from "@storybook-studio/book-layout";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { aiVersion, asset } from "../schema";
import { isCurrentVersion } from "./currentVersion";
import type { Database } from "./db";
import { displayableModerationStatuses } from "./media/moderation";

// The picture each page shows (SS-86): a chosen AI version made from the
// page's current original, else the original drawing. Print (SS-97) and
// preflight (SS-95) both place pictures by this rule. A chosen version that
// image moderation hides (SS-107) doesn't count. Internal: callers authorize
// first.

export interface PageDrawingRef {
  readonly id: string;
  readonly drawingAssetId: string | null;
  readonly drawingKey: string | null;
  readonly drawingType: string | null;
}

export interface ShownPicture {
  readonly key: string;
  readonly contentType: string | null;
  /** True when it is a chosen AI version, not the child's original. */
  readonly ai: boolean;
  /** True when AI made the whole picture from the page's words (SS-237), not a polished drawing. */
  readonly aiMade: boolean;
}

/** A drawing in the "Original art" spread (SS-131). */
export interface OriginalArtDrawing {
  /** The story page it belongs to (1-based, in print order). */
  readonly page: number;
  readonly key: string;
  readonly contentType: string | null;
}

/**
 * The "Original art" spread's drawings (SS-131): the child's own drawing (the
 * kept original) for each page that prints an AI version, in page order. A
 * words-only page keeps its pictures but prints none, so it has no place in
 * the spread (Codex, PR #118). `shown` is `shownPictures` for the same pages.
 */
export function originalArtDrawings(
  pages: readonly (PageDrawingRef & { readonly layout: LayoutId })[],
  shown: readonly (ShownPicture | null)[],
): OriginalArtDrawing[] {
  return pages.flatMap((p, i) =>
    shown[i]?.ai === true && p.drawingKey !== null && layoutHasPicture(p.layout) ? [{ page: i + 1, key: p.drawingKey, contentType: p.drawingType }] : [],
  );
}

/** One entry per page, in the same order: what it shows, or null. */
export async function shownPictures(db: Database, pages: readonly PageDrawingRef[]): Promise<(ShownPicture | null)[]> {
  const pageIds = pages.map((p) => p.id);
  const chosen =
    pageIds.length === 0
      ? []
      : await db
          .select({ pageId: aiVersion.pageId, feature: aiVersion.feature, sourceAssetId: aiVersion.sourceAssetId, key: asset.r2Key, contentType: asset.contentType })
          .from(aiVersion)
          .innerJoin(asset, eq(asset.id, aiVersion.assetId))
          .where(
            and(
              inArray(aiVersion.pageId, pageIds),
              eq(aiVersion.slot, "drawing"),
              isNotNull(aiVersion.chosenAt),
              // SS-107: a version image moderation hides is never the page's picture.
              inArray(asset.moderationStatus, [...displayableModerationStatuses]),
            ),
          );
  return pages.map((p) => {
    const version = chosen.find((v) => v.pageId === p.id && isCurrentVersion(v, p.drawingAssetId));
    if (version) return { key: version.key, contentType: version.contentType, ai: true, aiMade: version.feature === "page_picture" };
    return p.drawingKey === null ? null : { key: p.drawingKey, contentType: p.drawingType, ai: false, aiMade: false };
  });
}
