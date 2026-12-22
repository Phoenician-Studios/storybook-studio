import { layoutHasPicture } from "@storybook-studio/book-layout";
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { asset, cover, page, type assetModerationNotes } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import type { Database } from "./db";
import { loadBookResource } from "./loaders";
import { displayableModerationStatuses } from "./media/moderation";
import type { ReleaseAction } from "./releaseGate";
import { originalArtDrawings, shownPictures } from "./shownPictures";

// The pictures image moderation let through with a note for the parent
// (SS-205, owner decision 2026-12-22): fantasy violence at the vendor's
// lowest level. The approval gate shows them to the parent before they
// approve, and `approveBook` refuses until they were shown. What a book shows
// is print's rule (shownPictures.ts): the chosen AI version or the original
// on each page, the front cover, and, with the "Original art" spread, the
// kept originals it prints.

export type PictureNote = (typeof assetModerationNotes)[number];

export interface NotedPicture {
  /** What the approval says the parent was shown (`ApproveBookOptions.seenNotedPictures`). */
  readonly assetId: string;
  readonly note: PictureNote;
  readonly place: "page" | "cover" | "original_art";
  /** The story page (1-based), or null for the cover. */
  readonly page: number | null;
  /** True for an AI version, which is always labelled. */
  readonly ai: boolean;
}

export interface NotedPictureOptions {
  /** The book as printed with the "Original art" spread (SS-131). */
  readonly originalArt?: boolean;
}

/**
 * The noted pictures the book shows, cover first, then in page order.
 * Authorized as the release `action` itself, like `checkBookForRelease`: the
 * family's parent with the grown-up PIN and VPC, nobody else.
 */
export async function listNotedPictures(ctx: AccessContext, bookId: string, action: ReleaseAction, options: NotedPictureOptions = {}): Promise<readonly NotedPicture[]> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, action, resource, { type: "book", id: bookId });
  return loadNotedPictures(ctx.db, bookId, options);
}

/** The read itself, for a caller that has authorized the release. Internal, not exported from the package. */
export async function loadNotedPictures(db: Database, bookId: string, options: NotedPictureOptions): Promise<readonly NotedPicture[]> {
  const [pages, [front]] = await db.batch([
    db
      .select({ id: page.id, layout: page.layout, drawingAssetId: page.drawingAssetId, drawingKey: asset.r2Key, drawingType: asset.contentType })
      .from(page)
      .leftJoin(asset, eq(asset.id, page.drawingAssetId))
      .where(eq(page.bookId, bookId))
      .orderBy(asc(page.position)),
    db.select({ key: asset.r2Key }).from(cover).innerJoin(asset, eq(asset.id, cover.frontImageAssetId)).where(eq(cover.bookId, bookId)),
  ]);
  const shown = await shownPictures(db, pages);
  const placed: { readonly key: string; readonly place: NotedPicture["place"]; readonly page: number | null; readonly ai: boolean }[] = [
    ...(front ? [{ key: front.key, place: "cover" as const, page: null, ai: false }] : []),
    ...shown.flatMap((picture, i) => {
      const layout = pages[i]?.layout;
      // A words-only page keeps its picture but prints none. Changing the layout sends an approved book back to review.
      if (picture === null || layout === undefined || !layoutHasPicture(layout)) return [];
      return [{ key: picture.key, place: "page" as const, page: i + 1, ai: picture.ai }];
    }),
    ...(options.originalArt === true ? originalArtDrawings(pages, shown).map((o) => ({ key: o.key, place: "original_art" as const, page: o.page, ai: false })) : []),
  ];
  if (placed.length === 0) return [];

  // By R2 key (unique), so this never works out a second time which picture a page shows.
  const noted = await db
    .select({ id: asset.id, key: asset.r2Key, note: asset.moderationNote })
    .from(asset)
    .where(
      and(
        eq(asset.bookId, bookId),
        isNotNull(asset.moderationNote),
        // A hidden picture holds the book by itself and can't be shown here.
        inArray(asset.moderationStatus, [...displayableModerationStatuses]),
      ),
    );
  const byKey = new Map(noted.map((n) => [n.key, n]));
  return placed.flatMap((p) => {
    const found = byKey.get(p.key);
    return found === undefined || found.note === null ? [] : [{ assetId: found.id, note: found.note, place: p.place, page: p.page, ai: p.ai }];
  });
}
