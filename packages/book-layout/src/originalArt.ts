import type { Box } from "./box";
import type { PrintSpec } from "./printSpec";

/**
 * The "Original art" spread (SS-131; product plan §1 "The original is always
 * kept", §3.3a "Before and after page"): an optional spread at the back of
 * the printed book with the child's own drawing for each page that prints an
 * AI version, each captioned with its page number. The grown-up chooses it
 * when approving the book; it is built from the pages, never edited.
 *
 * The spread opens on facing pages, a left-hand page first (`planInterior`
 * adds an alignment blank when needed, as for a story spread). The left page
 * carries the heading and the smaller half of the drawings, the right page the
 * rest, so a single drawing faces the heading. Each page lays its drawings out
 * in an even grid inside the safe area, each fitted whole into its box (never
 * cropped), with its caption underneath.
 *
 * Like the rest of this package, boxes are in inches from the top-left bleed
 * corner of the page they are on.
 */

export const ORIGINAL_ART_TEXT = {
  heading: "Original art",
  subtitle: "The pictures as they were first drawn.",
  /** Sizes in inches. The heading and subtitle match the keepsake pages' (print's `.keepsake` styles). */
  headingSizeIn: 0.36,
  subtitleSizeIn: 0.2,
  captionSizeIn: 0.16,
} as const;

/** "Page 4": which story page the drawing belongs to (1-based, as the editor numbers pages). */
export function originalArtCaption(page: number): string {
  return `Page ${page}`;
}

/** Space the heading and subtitle take at the top of the left page, gap included. */
export const ORIGINAL_ART_HEADING_BLOCK_IN = 1;
/** Space between drawings in the grid. */
export const ORIGINAL_ART_GAP_IN = 0.2;
/** Height of a caption line, and the space between a drawing and its caption. */
export const ORIGINAL_ART_CAPTION_IN = 0.26;
export const ORIGINAL_ART_CAPTION_GAP_IN = 0.06;

/** Which drawings go on each page: indexes into the list of drawings, left page first. */
export function splitOriginalArt(count: number): { readonly left: readonly number[]; readonly right: readonly number[] } {
  if (!Number.isInteger(count) || count < 0) throw new Error("The original art count must be a whole number");
  const onLeft = Math.floor(count / 2);
  const all = Array.from({ length: count }, (_, i) => i);
  return { left: all.slice(0, onLeft), right: all.slice(onLeft) };
}

export interface OriginalArtCell {
  /** Where the drawing goes: fitted whole inside this box. */
  readonly picture: Box;
  /** Where its caption goes, under the drawing. */
  readonly caption: Box;
}

export interface OriginalArtPageLayout {
  /** The heading and subtitle (the left page only). */
  readonly heading: Box | null;
  /** One cell per drawing on this page, in reading order (rows, left to right). */
  readonly cells: readonly OriginalArtCell[];
}

/** The page's safe area: the trim box less the safe inset on every side, as the keepsake pages use. */
function safeArea(spec: PrintSpec): Box {
  return {
    x: spec.bleedIn + spec.safeInsetIn,
    y: spec.bleedIn + spec.safeInsetIn,
    width: spec.trimWidthIn - 2 * spec.safeInsetIn,
    height: spec.trimHeightIn - 2 * spec.safeInsetIn,
  };
}

/** The boxes on one page of the spread, for `count` drawings on that page. */
export function originalArtPageLayout(spec: PrintSpec, side: "left" | "right", count: number): OriginalArtPageLayout {
  if (!Number.isInteger(count) || count < 0) throw new Error("The original art count must be a whole number");
  const safe = safeArea(spec);
  const heading = side === "left" ? { x: safe.x, y: safe.y, width: safe.width, height: ORIGINAL_ART_HEADING_BLOCK_IN } : null;
  const top = heading ? safe.y + ORIGINAL_ART_HEADING_BLOCK_IN : safe.y;
  const area: Box = { x: safe.x, y: top, width: safe.width, height: safe.y + safe.height - top };
  if (count === 0) return { heading, cells: [] };

  const columns = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / columns);
  const cellWidth = (area.width - (columns - 1) * ORIGINAL_ART_GAP_IN) / columns;
  const cellHeight = (area.height - (rows - 1) * ORIGINAL_ART_GAP_IN) / rows;
  const pictureHeight = cellHeight - ORIGINAL_ART_CAPTION_IN - ORIGINAL_ART_CAPTION_GAP_IN;
  const cells: OriginalArtCell[] = [];
  for (let i = 0; i < count; i++) {
    const x = area.x + (i % columns) * (cellWidth + ORIGINAL_ART_GAP_IN);
    const y = area.y + Math.floor(i / columns) * (cellHeight + ORIGINAL_ART_GAP_IN);
    cells.push({
      picture: { x, y, width: cellWidth, height: pictureHeight },
      caption: { x, y: y + pictureHeight + ORIGINAL_ART_CAPTION_GAP_IN, width: cellWidth, height: ORIGINAL_ART_CAPTION_IN },
    });
  }
  return { heading, cells };
}
