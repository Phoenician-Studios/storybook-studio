import { pageGeometry, type LayoutId, type PageGeometry } from "./layouts";
import type { PrintSpec } from "./printSpec";
import { splitOriginalArt } from "./originalArt";

/**
 * The printed interior, page by page (SS-97): which story page, keepsake
 * page or blank goes on each printed page. The print renderer lays out its
 * PDF from this, and the flipbook preview (SS-94) must page through the same
 * list, so the preview and the printed book match page for page.
 *
 * A `spread` story page fills two printed pages: each shows its half of the
 * spread's picture (`offsetXIn` is where that half starts on the spread), with
 * the bleed running past the gutter into the other half. The printed book
 * opens on a right-hand page (page 1), so a spread's left half must fall on
 * an even page number (a left-hand page) and its right half on the facing
 * page: when it would start on a right-hand page, an alignment blank goes
 * first, so the two halves face each other and never print on the two sides
 * of one leaf.
 *
 * The optional "Original art" spread (SS-131, ./originalArt.ts) comes after
 * the story and before the keepsake pages, on facing pages like a story
 * spread: `items` are indexes into the book's original drawings.
 */
export type PlannedPage =
  | {
      readonly kind: "story";
      /** Index into the story pages given to `planInterior` (their print order). */
      readonly storyIndex: number;
      readonly geometry: PageGeometry;
      /** For a spread: which half. Absent on a single page. */
      readonly half?: "left" | "right";
      /** Where this printed page starts on the spread, in inches (0 for a single page or the left half). */
      readonly offsetXIn: number;
    }
  | {
      readonly kind: "original_art";
      readonly side: "left" | "right";
      /** Indexes into the original drawings given to `planInterior` (their order), in reading order. */
      readonly items: readonly number[];
    }
  | { readonly kind: "keepsake"; readonly keepsake: "about_the_author" | "copyright" }
  | {
      readonly kind: "blank";
      /** `alignment`: before a spread (a story spread or the original art), so it opens on facing pages; `fill`: up to the spec's minimum or an even count. */
      readonly reason: "alignment" | "fill";
    };

export interface InteriorPlan {
  readonly pages: readonly PlannedPage[];
  /** Printed pages used by the story (a spread counts two), with any alignment blanks among them. */
  readonly storyPrintedPages: number;
  /** Printed pages used by the "Original art" spread, with its alignment blank if it needed one (0 without it). */
  readonly originalArtPrintedPages: number;
  /** All blank pages: alignment blanks before spreads and fill blanks at the end. */
  readonly blankPages: number;
  /** False when the story and keepsake pages are already over the spec's maximum. */
  readonly fits: boolean;
}

export interface InteriorOptions {
  /** How many original drawings the "Original art" spread shows (SS-131). 0 or absent: no spread. */
  readonly originalArt?: number;
}

/** The interior for story pages in order (each with its layout), under `spec`. */
export function planInterior(storyPages: readonly { readonly layout: LayoutId }[], spec: PrintSpec, options: InteriorOptions = {}): InteriorPlan {
  const pages: PlannedPage[] = [];
  storyPages.forEach((p, storyIndex) => {
    const geometry = pageGeometry(spec.product, p.layout);
    if (geometry.pageCount === 2) {
      // pages.length is the 0-based index of the next printed page; an even index is a right-hand page.
      if (pages.length % 2 === 0) pages.push({ kind: "blank", reason: "alignment" });
      pages.push({ kind: "story", storyIndex, geometry, half: "left", offsetXIn: 0 });
      pages.push({ kind: "story", storyIndex, geometry, half: "right", offsetXIn: spec.trimWidthIn });
    } else {
      pages.push({ kind: "story", storyIndex, geometry, offsetXIn: 0 });
    }
  });
  const storyPrintedPages = pages.length;
  const { left, right } = splitOriginalArt(options.originalArt ?? 0);
  if (left.length + right.length > 0) {
    if (pages.length % 2 === 0) pages.push({ kind: "blank", reason: "alignment" });
    pages.push({ kind: "original_art", side: "left", items: left }, { kind: "original_art", side: "right", items: right });
  }
  const originalArtPrintedPages = pages.length - storyPrintedPages;
  pages.push({ kind: "keepsake", keepsake: "about_the_author" }, { kind: "keepsake", keepsake: "copyright" });
  const used = pages.length;
  let total = Math.max(used, spec.pages.min);
  while (total % spec.pages.multipleOf !== 0) total++;
  const fill = total - used;
  for (let i = 0; i < fill; i++) pages.push({ kind: "blank", reason: "fill" });
  const blankPages = pages.filter((p) => p.kind === "blank").length;
  return { pages, storyPrintedPages, originalArtPrintedPages, blankPages, fits: total <= spec.pages.max };
}
