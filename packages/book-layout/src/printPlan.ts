import { pageGeometry, type LayoutId, type PageGeometry } from "./layouts";
import type { PrintSpec } from "./printSpec";
import { KEEPSAKE_PAGE_COUNT } from "./pageCounts";

/**
 * The printed interior, page by page (SS-97): which story page, keepsake
 * page or blank goes on each printed page. The print renderer lays out its
 * PDF from this, and the flipbook preview (SS-94) must page through the same
 * list, so the preview and the printed book match page for page.
 *
 * A `spread` story page fills two printed pages: each shows its half of the
 * spread's picture (`offsetXIn` is where that half starts on the spread), with
 * the bleed running past the gutter into the other half.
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
  | { readonly kind: "keepsake"; readonly keepsake: "about_the_author" | "copyright" }
  | { readonly kind: "blank" };

export interface InteriorPlan {
  readonly pages: readonly PlannedPage[];
  /** Printed pages used by the story (a spread counts two). */
  readonly storyPrintedPages: number;
  readonly blankPages: number;
  /** False when the story and keepsake pages are already over the spec's maximum. */
  readonly fits: boolean;
}

/** The interior for story pages in order (each with its layout), under `spec`. */
export function planInterior(storyPages: readonly { readonly layout: LayoutId }[], spec: PrintSpec): InteriorPlan {
  const pages: PlannedPage[] = [];
  storyPages.forEach((p, storyIndex) => {
    const geometry = pageGeometry(spec.product, p.layout);
    if (geometry.pageCount === 2) {
      pages.push({ kind: "story", storyIndex, geometry, half: "left", offsetXIn: 0 });
      pages.push({ kind: "story", storyIndex, geometry, half: "right", offsetXIn: spec.trimWidthIn });
    } else {
      pages.push({ kind: "story", storyIndex, geometry, offsetXIn: 0 });
    }
  });
  const storyPrintedPages = pages.length;
  pages.push({ kind: "keepsake", keepsake: "about_the_author" }, { kind: "keepsake", keepsake: "copyright" });
  const used = storyPrintedPages + KEEPSAKE_PAGE_COUNT;
  let total = Math.max(used, spec.pages.min);
  while (total % spec.pages.multipleOf !== 0) total++;
  const blankPages = total - used;
  for (let i = 0; i < blankPages; i++) pages.push({ kind: "blank" });
  return { pages, storyPrintedPages, blankPages, fits: total <= spec.pages.max };
}
