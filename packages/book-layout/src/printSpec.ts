import { box, type Box } from "./box";
import { BLEED_IN, SAFE_INSET_IN, trimSizes, type TrimId } from "./trim";
import { PRINT_DPI } from "./units";
import { PRINTED_PAGES } from "./pageCounts";

/**
 * The print spec (SS-97): everything a print file must meet for one product.
 * The POD vendor isn't chosen yet (SS-99), so every spec here is INTERIM
 * until the vendor is chosen: a common square children's-book trim, 300 DPI,
 * 0.125 in bleed (product plan §5) and our own safe area. When the vendor is
 * signed, replace these values with theirs in one PR (and check
 * `SAFE_INSET_IN` and `BLEED_IN` in trim.ts, which the editor and preview
 * use too: `assertSpecMatchesLayout` fails if they drift apart).
 */
export interface SpineSpec {
  /** Paper thickness per printed page (one side of a leaf), in inches. */
  readonly inchesPerPage: number;
  /** Added for the boards of a case-bound cover; 0 for a softcover. */
  readonly boardAllowanceIn: number;
  /** The thinnest spine the vendor accepts. */
  readonly minIn: number;
}

export interface PrintSpec {
  /** Stable key, stored nowhere yet; logged with a preflight failure. */
  readonly id: string;
  /** The POD vendor this spec is theirs, or null while it is our interim guess (SS-99). */
  readonly vendor: string | null;
  /** True until the vendor's own spec replaces it. */
  readonly interim: boolean;
  readonly product: TrimId;
  readonly trimWidthIn: number;
  readonly trimHeightIn: number;
  readonly dpi: number;
  /** Bleed on every outside edge of every interior page and of the cover. */
  readonly bleedIn: number;
  /** How far inside the trim text must stay. */
  readonly safeInsetIn: number;
  /** Printed interior pages allowed, and the multiple the count must be. */
  readonly pages: { readonly min: number; readonly max: number; readonly multipleOf: number };
  readonly spine: SpineSpec;
  /**
   * Extra cover material that wraps around the boards of a hardcover, on
   * each outside edge beyond the bleed. 0 for a softcover.
   */
  readonly coverWrapIn: number;
}

const interimSpine = { inchesPerPage: 0.0025, minIn: 0.125 } as const;

/** One spec per print product. INTERIM until the vendor is chosen (SS-99). */
export const printSpecs: Readonly<Record<TrimId, PrintSpec>> = {
  softcover_8x8: {
    id: "interim-softcover-8x8",
    vendor: null,
    interim: true,
    product: "softcover_8x8",
    trimWidthIn: trimSizes.softcover_8x8.widthIn,
    trimHeightIn: trimSizes.softcover_8x8.heightIn,
    dpi: PRINT_DPI,
    bleedIn: BLEED_IN,
    safeInsetIn: SAFE_INSET_IN,
    pages: { min: PRINTED_PAGES.min, max: PRINTED_PAGES.max, multipleOf: 2 },
    spine: { ...interimSpine, boardAllowanceIn: 0 },
    coverWrapIn: 0,
  },
  hardcover_8_5x8_5: {
    id: "interim-hardcover-8.5x8.5",
    vendor: null,
    interim: true,
    product: "hardcover_8_5x8_5",
    trimWidthIn: trimSizes.hardcover_8_5x8_5.widthIn,
    trimHeightIn: trimSizes.hardcover_8_5x8_5.heightIn,
    dpi: PRINT_DPI,
    bleedIn: BLEED_IN,
    safeInsetIn: SAFE_INSET_IN,
    pages: { min: PRINTED_PAGES.min, max: PRINTED_PAGES.max, multipleOf: 2 },
    spine: { ...interimSpine, boardAllowanceIn: 0.25 },
    coverWrapIn: 0.625,
  },
};

/**
 * The interim default: an 8.5 × 8.5 in square hardcover, the most common
 * square picture-book trim. INTERIM until the vendor is chosen (SS-99).
 */
export const interimPrintSpec: PrintSpec = printSpecs.hardcover_8_5x8_5;

export class PrintSpecMismatchError extends Error {
  override readonly name = "PrintSpecMismatchError";
}

/**
 * The editor and preview place pages with trim.ts; print must use the same
 * numbers, or print and preview stop matching. Throws if a swapped-in spec
 * disagrees with the page layout module.
 */
export function assertSpecMatchesLayout(spec: PrintSpec): void {
  const trim = trimSizes[spec.product];
  if (spec.trimWidthIn !== trim.widthIn || spec.trimHeightIn !== trim.heightIn) throw new PrintSpecMismatchError("trim");
  if (spec.bleedIn !== BLEED_IN) throw new PrintSpecMismatchError("bleed");
  if (spec.safeInsetIn !== SAFE_INSET_IN) throw new PrintSpecMismatchError("safe_area");
}

/** Spine width for a number of printed interior pages, rounded up to a thousandth of an inch. */
export function spineWidthIn(spec: PrintSpec, printedPageCount: number): number {
  if (!Number.isInteger(printedPageCount) || printedPageCount <= 0) throw new RangeError("printed pages must be a positive whole number");
  const raw = printedPageCount * spec.spine.inchesPerPage + spec.spine.boardAllowanceIn;
  return Math.ceil(Math.max(raw, spec.spine.minIn) * 1000) / 1000;
}

/**
 * The narrowest spine that carries the title: below it the text is too small
 * to read and too close to the folds to print safely. INTERIM until the
 * vendor is chosen (SS-99, SS-44): replace with the vendor's own rule.
 */
export const SPINE_TEXT_MIN_IN = 0.25;

/** Whether a spine this wide carries the title. The cover designer and the print renderer both ask this. */
export function spineTextFits(spineWidth: number): boolean {
  return spineWidth >= SPINE_TEXT_MIN_IN;
}

/**
 * The one-piece cover (back, spine, front), in inches from the top-left
 * corner of its outer edge (bleed and any hardcover wrap included).
 */
export interface CoverGeometry {
  readonly spineWidthIn: number;
  /** The whole sheet: its size is the cover PDF's page size. */
  readonly sheetBox: Box;
  readonly backTrimBox: Box;
  readonly spineBox: Box;
  readonly frontTrimBox: Box;
  /** Where text must stay on the back and the front. */
  readonly backSafeBox: Box;
  readonly frontSafeBox: Box;
}

export function coverGeometry(spec: PrintSpec, printedPageCount: number): CoverGeometry {
  const spine = spineWidthIn(spec, printedPageCount);
  const edge = spec.bleedIn + spec.coverWrapIn;
  const w = spec.trimWidthIn;
  const h = spec.trimHeightIn;
  const back = box(edge, edge, w, h);
  const spineBox = box(edge + w, edge, spine, h);
  const front = box(edge + w + spine, edge, w, h);
  const inset = (b: Box) => box(b.x + spec.safeInsetIn, b.y + spec.safeInsetIn, b.width - 2 * spec.safeInsetIn, b.height - 2 * spec.safeInsetIn);
  return {
    spineWidthIn: spine,
    sheetBox: box(0, 0, 2 * w + spine + 2 * edge, h + 2 * edge),
    backTrimBox: back,
    spineBox,
    frontTrimBox: front,
    backSafeBox: inset(back),
    frontSafeBox: inset(front),
  };
}

/** Size of one interior PDF page: the trim plus bleed on every edge. */
export function interiorPageSizeIn(spec: PrintSpec): { readonly widthIn: number; readonly heightIn: number } {
  return { widthIn: spec.trimWidthIn + 2 * spec.bleedIn, heightIn: spec.trimHeightIn + 2 * spec.bleedIn };
}
