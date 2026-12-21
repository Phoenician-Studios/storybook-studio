import { planInterior, printSpecs, type TrimId } from "@storybook-studio/book-layout";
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
import { magicPolishLabel } from "@/lib/aiVersions/view";

// Server-only: a book's printed pages for the flipbook (SS-94), in print order
// (`planInterior` under the product's print spec, packages/book-layout: the
// same plan the print renderer, SS-97, lays its PDF out from). Pages and
// pictures are read as the session actor through the policy layer
// (`listPages` and `getBookAiState` as book.read; each picture's signed,
// short-lived URL from `issueAssetDownloadUrl` as asset.read).

export interface FlipbookView {
  readonly pages: readonly FlipbookPageView[];
  /** Story pages the book has. Zero before the outline makes them. */
  readonly storyPages: number;
  /** False when the book is longer than the print formats allow. */
  readonly fits: boolean;
  /** When the first picture URL expires, in ms from now; null without pictures. The page refreshes before then. */
  readonly picturesExpireInMs: number | null;
}

export async function loadFlipbookView(access: AccessContext, media: MediaContext, bookId: string, trim: TrimId): Promise<FlipbookView> {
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

  const plan = planInterior(pages, printSpecs[trim]);
  const label = magicPolishLabel();
  const view = plan.pages.map((p, i): FlipbookPageView => {
    const number = i + 1;
    if (p.kind === "blank") return { number, kind: "blank" };
    // The keepsake pages need the book's credits (SS-92) and its finished date (SS-96): shown as waiting until then.
    if (p.kind === "keepsake") return { number, kind: "keepsake", keepsake: p.keepsake, content: null };
    // The preview plans without the "Original art" spread (SS-131), so there is none to show yet.
    if (p.kind === "original_art") throw new Error("The plan has an Original art page the preview didn't ask for");
    const page = pages[p.storyIndex];
    if (!page) throw new Error("The plan names a story page the book doesn't have");
    const shown = aiByPage.get(page.id)?.picture;
    return {
      number,
      kind: "story",
      pageId: page.id,
      layout: page.layout,
      part: p.half ?? "whole",
      text: page.text,
      imageUrl: imageUrls.get(page.id) ?? null,
      aiLabel: shown?.kind === "ai_version" ? label : null,
    };
  });
  return {
    pages: view,
    storyPages: pages.length,
    fits: plan.fits,
    picturesExpireInMs: firstExpiry === null ? null : Math.max(0, firstExpiry - Date.now()),
  };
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
