import { box, contains, type Box } from "./box";
import { BLEED_IN, SAFE_INSET_IN, trimSizes, type TrimId } from "./trim";

/**
 * Page layouts. Product plan §3.2. The ids match `pageLayouts` in
 * packages/db/src/schema/enums.ts.
 */
export const layoutIds = ["full_bleed", "picture_top", "text_only", "spread"] as const;
export type LayoutId = (typeof layoutIds)[number];

/** Share of the trim height the picture takes in `picture_top` (Editor mockup). */
export const PICTURE_TOP_SPLIT = 0.65;

/** Space between the picture and the text in `picture_top`. */
export const PICTURE_TEXT_GAP_IN = 0.25;

/**
 * Everything the editor, the preview and the print renderer need to place a
 * page. All boxes are in inches from the top-left corner of the bleed edge.
 */
export interface PageGeometry {
  readonly trim: TrimId;
  readonly layout: LayoutId;
  /** 1 for a single page, 2 for a two-page spread. */
  readonly pageCount: 1 | 2;
  /** The whole printed area, including bleed. Its size is the export size. */
  readonly bleedBox: Box;
  /** Where the paper is cut. */
  readonly trimBox: Box;
  /** One per page. Text must sit inside one of them. */
  readonly safeBoxes: readonly Box[];
  /** The binding line of a spread, as an x position. Absent on a single page. */
  readonly gutterX?: number;
  /** Where the drawing goes. Absent on `text_only`. */
  readonly picture?: Box;
  /** Where the words go. Absent on `full_bleed` and `spread`. */
  readonly text?: Box;
}

/**
 * Whether a page in this layout prints a picture (every layout but
 * `text_only`, whatever the format: the same as `pageGeometry(...).picture`).
 * A page keeps its drawing when it switches to words only, but print shows
 * none, so neither does anything built from printed pictures (the "Original
 * art" spread, SS-131).
 */
export function layoutHasPicture(layout: LayoutId): boolean {
  return layout !== "text_only";
}

/**
 * Whether a page in this layout prints words (the same as
 * `pageGeometry(...).text`). A page keeps its words when it switches to an
 * all-picture layout, so anything that leaves the family (a shared copy,
 * SS-103) asks this first.
 */
export function layoutHasText(layout: LayoutId): boolean {
  return layout === "picture_top" || layout === "text_only";
}

export function isLayoutId(value: unknown): value is LayoutId {
  return typeof value === "string" && (layoutIds as readonly string[]).includes(value);
}

/** The geometry of one page (or spread) for a print product and layout. */
export function pageGeometry(trim: TrimId, layout: LayoutId): PageGeometry {
  const { widthIn, heightIn } = trimSizes[trim];
  const pageCount = layout === "spread" ? 2 : 1;
  const trimWidth = widthIn * pageCount;

  const bleedBox = box(0, 0, trimWidth + 2 * BLEED_IN, heightIn + 2 * BLEED_IN);
  const trimBox = box(BLEED_IN, BLEED_IN, trimWidth, heightIn);
  const safeBoxes = Array.from({ length: pageCount }, (_, i) =>
    box(
      BLEED_IN + i * widthIn + SAFE_INSET_IN,
      BLEED_IN + SAFE_INSET_IN,
      widthIn - 2 * SAFE_INSET_IN,
      heightIn - 2 * SAFE_INSET_IN,
    ),
  );
  const base = { trim, layout, pageCount, bleedBox, trimBox, safeBoxes } as const;

  switch (layout) {
    case "full_bleed":
      return { ...base, picture: bleedBox };
    case "spread":
      return { ...base, gutterX: BLEED_IN + widthIn, picture: bleedBox };
    case "text_only":
      return { ...base, text: safeBoxes[0] };
    case "picture_top": {
      const pictureBottom = BLEED_IN + heightIn * PICTURE_TOP_SPLIT;
      const textTop = pictureBottom + PICTURE_TEXT_GAP_IN;
      const safeBottom = BLEED_IN + heightIn - SAFE_INSET_IN;
      return {
        ...base,
        picture: box(0, 0, bleedBox.width, pictureBottom),
        text: box(BLEED_IN + SAFE_INSET_IN, textTop, widthIn - 2 * SAFE_INSET_IN, safeBottom - textTop),
      };
    }
  }
}

/** Whether a box sits entirely inside one page's safe area (never across the gutter). */
export function isInSafeArea(geometry: PageGeometry, b: Box): boolean {
  return geometry.safeBoxes.some((safe) => contains(safe, b));
}
