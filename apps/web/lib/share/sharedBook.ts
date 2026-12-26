import type { TrimId } from "@storybook-studio/book-layout";
import { AccessDeniedError, openShareLink, readSharedBook, type SharedBookView, type ShareVisit } from "@storybook-studio/db/access";
import type { FlipbookPageView } from "@/components/preview/flipbookTypes";
import { aiPictureLabel } from "@/lib/aiVersions/view";
import { getBindings } from "@/lib/bindings";
import { sharedPictureOptions } from "@/lib/moderation/server";
import { layoutFlipbook } from "@/lib/preview/flipbookView";
import { viewerTrim, withoutPaddingPages } from "@/lib/viewer/bookViewerView";
import { shareLinksOpenFor } from "./open";

// Server-only: what the holder of a family share link sees (SS-103,
// docs/share-links.md). There is no session here and none is read: the link's
// secret is looked up by its hash, and everything shown comes from
// `readSharedBook`, which the policy confines to that one shared copy.

export interface SharedFlipbook {
  readonly title: string;
  readonly creditLine: string | null;
  readonly trim: TrimId;
  readonly pages: readonly FlipbookPageView[];
  readonly picturesExpireInMs: number | null;
}

/**
 * The shared copy behind `secret`, or null. Null never says why: an unknown,
 * expired or turned-off link, a withdrawn consent, the feature switched off,
 * and a book that changed or is being checked all look the same.
 * `visit` goes in the parent's view log (SS-105) when the book is shown.
 */
export async function loadSharedFlipbook(secret: string, visit: ShareVisit): Promise<SharedFlipbook | null> {
  const { db, media } = await getBindings();
  const opened = await openShareLink(db, secret);
  if (opened === null || !(await shareLinksOpenFor(opened.familyId))) return null;
  let book: SharedBookView | null;
  try {
    book = await readSharedBook({ db, actor: opened.actor }, media, visit, await sharedPictureOptions(opened.familyId));
  } catch (error) {
    // Turned off or run out since the line above.
    if (error instanceof AccessDeniedError) return null;
    throw error;
  }
  return book === null ? null : toFlipbook(book);
}

function toFlipbook(book: SharedBookView): SharedFlipbook {
  const { pages } = layoutFlipbook(
    // The page's place in the book stands in for its ID, which stays on the server.
    book.pages.map((page, i) => ({ pageId: `page-${i + 1}`, layout: page.layout, text: page.text, imageUrl: page.pictureUrl, aiLabel: page.ai ? aiPictureLabel(page.aiMade ? "page_picture" : "magic_polish") : null })),
    book.originalArt.map((drawing) => ({ page: drawing.page, imageUrl: drawing.pictureUrl })),
    viewerTrim,
  );
  return {
    title: book.title,
    creditLine: book.creditLine,
    trim: viewerTrim,
    // "About the author" and the copyright page come last and are placeholders on screen; the credit line stands in for them.
    pages: withoutPaddingPages(pages.filter((page) => page.kind !== "keepsake")),
    picturesExpireInMs: book.picturesExpireAt === null ? null : Math.max(0, book.picturesExpireAt.getTime() - Date.now()),
  };
}
