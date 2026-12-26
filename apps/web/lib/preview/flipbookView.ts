import { layoutHasPicture, planInterior, printSpecs, type TrimId } from "@storybook-studio/book-layout";
import {
  getBookAiState,
  InvalidInputError,
  issueAssetDownloadUrl,
  listPages,
  type AccessContext,
  type MediaContext,
  type SignedUrl,
} from "@storybook-studio/db/access";
import type { FlipbookPageView } from "@/components/preview/flipbookTypes";
import { aiPictureLabel } from "@/lib/aiVersions/view";

// Server-only: a book's printed pages for the flipbook (SS-94), in print order
// (`planInterior` under the product's print spec, packages/book-layout: the
// same plan the print renderer, SS-97, lays its PDF out from). Pages and
// pictures are read as the session actor through the policy layer
// (`listPages` and `getBookAiState` as book.read; each picture's signed,
// short-lived URL from `issueAssetDownloadUrl` as asset.read).
//
// With `originalArt`, the plan includes the "Original art" spread (SS-131):
// the kept original of each page that shows an AI version, as print builds it
// (`originalArtDrawings` in packages/db).

export interface FlipbookView {
  readonly pages: readonly FlipbookPageView[];
  /** Story pages the book has. Zero before the outline makes them. */
  readonly storyPages: number;
  /** False when the book is longer than the print formats allow. */
  readonly fits: boolean;
  /** When the first picture URL expires, in ms from now; null without pictures. The page refreshes before then. */
  readonly picturesExpireInMs: number | null;
}

export interface FlipbookOptions {
  /** Show the "Original art" spread (SS-131). */
  readonly originalArt?: boolean;
}

export async function loadFlipbookView(access: AccessContext, media: MediaContext, bookId: string, trim: TrimId, options: FlipbookOptions = {}): Promise<FlipbookView> {
  const pages = await listPages(access, bookId);
  const ai = await getBookAiState(access, bookId);
  const aiByPage = new Map(ai.pages.map((p) => [p.pageId, p]));

  // One signed URL per picture, even when a spread shows it on two pages.
  const imageUrls = new Map<string, string | null>();
  let firstExpiry: number | null = null;
  for (const page of pages) {
    const picture = aiByPage.get(page.id)?.picture;
    if (!picture?.assetId) continue;
    const signed = await downloadUrl(access, media, picture.assetId);
    imageUrls.set(page.id, signed?.url ?? null);
    if (signed) firstExpiry = Math.min(firstExpiry ?? Infinity, signed.expiresAt.getTime());
  }

  // The spread's drawings, as print picks them (`originalArtDrawings`): the child's own drawing on
  // each page that prints an AI version. A words-only page prints no picture, so it has none.
  const originals =
    options.originalArt === true
      ? pages.flatMap((page, i) =>
          aiByPage.get(page.id)?.picture?.kind === "ai_version" && page.drawingAssetId !== null && layoutHasPicture(page.layout) ? [{ page: i + 1, assetId: page.drawingAssetId }] : [],
        )
      : [];
  const originalUrls: (string | null)[] = [];
  for (const original of originals) {
    const signed = await downloadUrl(access, media, original.assetId);
    originalUrls.push(signed?.url ?? null);
    if (signed) firstExpiry = Math.min(firstExpiry ?? Infinity, signed.expiresAt.getTime());
  }

  const labelOf = (pageId: string) => {
    const picture = aiByPage.get(pageId)?.picture;
    return picture?.kind === "ai_version" ? aiPictureLabel(picture.version.provenance.feature) : null;
  };
  const { pages: view, fits } = layoutFlipbook(
    pages.map((page) => ({
      pageId: page.id,
      layout: page.layout,
      text: page.text,
      imageUrl: imageUrls.get(page.id) ?? null,
      aiLabel: labelOf(page.id),
    })),
    originals.map((original, i) => ({ page: original.page, imageUrl: originalUrls[i] ?? null })),
    trim,
  );
  return {
    pages: view,
    storyPages: pages.length,
    fits,
    picturesExpireInMs: firstExpiry === null ? null : Math.max(0, firstExpiry - Date.now()),
  };
}

/** A story page as the flipbook shows it, before it is laid out in print order. */
export type FlipbookStoryPage = Pick<Extract<FlipbookPageView, { kind: "story" }>, "pageId" | "layout" | "text" | "imageUrl" | "aiLabel">;

/**
 * Story pages (and the "Original art" spread's drawings, if any) in print
 * order. Pure: the family's flipbook above and the shared copy (SS-103,
 * lib/share/sharedBook.ts) both lay their pages out with it.
 */
export function layoutFlipbook(
  pages: readonly FlipbookStoryPage[],
  originals: readonly { readonly page: number; readonly imageUrl: string | null }[],
  trim: TrimId,
): { readonly pages: readonly FlipbookPageView[]; readonly fits: boolean } {
  const plan = planInterior(pages, printSpecs[trim], { originalArt: originals.length });
  const view = plan.pages.map((p, i): FlipbookPageView => {
    const number = i + 1;
    if (p.kind === "blank") return { number, kind: "blank" };
    // The keepsake pages need the book's credits (SS-92) and its finished date (SS-96): shown as waiting until then.
    if (p.kind === "keepsake") return { number, kind: "keepsake", keepsake: p.keepsake, content: null };
    if (p.kind === "original_art") {
      const drawings = p.items.map((item) => {
        const original = originals[item];
        if (!original) throw new Error("The plan names an original drawing the book doesn't have");
        return original;
      });
      return { number, kind: "original_art", side: p.side, drawings };
    }
    const page = pages[p.storyIndex];
    if (!page) throw new Error("The plan names a story page the book doesn't have");
    return { number, kind: "story", part: p.half ?? "whole", ...page };
  });
  return { pages: view, fits: plan.fits };
}

/** A picture whose upload hasn't finished shows as no picture yet. */
async function downloadUrl(access: AccessContext, media: MediaContext, assetId: string): Promise<SignedUrl | null> {
  try {
    return await issueAssetDownloadUrl(access, media, assetId);
  } catch (error) {
    if (error instanceof InvalidInputError) return null;
    throw error;
  }
}
