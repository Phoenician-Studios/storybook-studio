import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, type PDFPage } from "pdf-lib";

// Preflight for the print files (SS-97), with pdf-lib. A PDF from the
// renderer passes only if:
// - it has the expected number of pages (the interior plan's count, inside the
//   spec's minimum, maximum and multiple; the cover: one sheet);
// - every page's MediaBox is the expected size, bleed included (to within
//   half a point, since Chromium rounds page sizes to points);
// - every font it uses is embedded (FontFile, FontFile2 or FontFile3 in the
//   font descriptor; Type 3 fonts carry their glyphs inline);
// - each of the theme's fonts it must use (`requiredFonts`) is among them, so
//   a browser that fell back to another font fails rather than printing a
//   book set differently from the editor and preview. A few glyphs the theme
//   font lacks (an emoji, say) may still come from a fallback.
// Before checking, it stamps each page's TrimBox (the trim, inset by the
// bleed and any hardcover wrap) and BleedBox, which the printer reads.
// Failures are closed-set codes, safe to log: never text from the file.

export const preflightFailures = ["unreadable", "page_count", "page_size", "font_not_embedded", "font_substituted"] as const;
export type PreflightFailure = (typeof preflightFailures)[number];

export interface PreflightSpec {
  readonly pageCount: number;
  /** Page size, bleed (and any wrap) included. */
  readonly widthIn: number;
  readonly heightIn: number;
  /** Bleed on every edge. */
  readonly bleedIn: number;
  /** Hardcover wrap beyond the bleed on every edge (0 for the interior and softcovers). */
  readonly wrapIn: number;
  /** Font families (for example "Atkinson Hyperlegible") that must be embedded. */
  readonly requiredFonts?: readonly string[];
}

export type PreflightResult = { readonly ok: true; readonly pdf: Uint8Array } | { readonly ok: false; readonly failures: readonly PreflightFailure[] };

const POINTS_PER_INCH = 72;
/** Half a point: Chromium rounds page sizes to whole points. */
const SIZE_TOLERANCE_PT = 0.5;

function fontEmbedded(font: PDFDict): boolean {
  const subtype = font.lookup(PDFName.of("Subtype"));
  if (subtype === PDFName.of("Type3")) return true;
  let descriptorOwner: PDFDict = font;
  if (subtype === PDFName.of("Type0")) {
    const descendants = font.lookup(PDFName.of("DescendantFonts"));
    const first = descendants instanceof PDFArray ? descendants.lookup(0) : undefined;
    if (!(first instanceof PDFDict)) return false;
    descriptorOwner = first;
  }
  const descriptor = descriptorOwner.lookup(PDFName.of("FontDescriptor"));
  if (!(descriptor instanceof PDFDict)) return false;
  return ["FontFile", "FontFile2", "FontFile3"].some((key) => descriptor.get(PDFName.of(key)) !== undefined);
}

/** A font's name without the subset tag ("ABCDEF+") or separators, lowercased: "atkinsonhyperlegible-bold" → "atkinsonhyperlegiblebold". */
function fontKey(name: string): string {
  return name.replace(/^[A-Z]{6}\+/, "").replace(/[^a-z0-9]/gi, "").toLowerCase();
}

/** Every font in a resources dictionary and the form XObjects it draws, each checked once; their names go in `names`. */
function allFontsEmbedded(resources: PDFDict | undefined, seen: Set<PDFDict>, names: Set<string>): boolean {
  if (resources === undefined || seen.has(resources)) return true;
  seen.add(resources);
  const fonts = resources.lookup(PDFName.of("Font"));
  if (fonts instanceof PDFDict) {
    for (const [, value] of fonts.entries()) {
      const font = value instanceof PDFRef ? fonts.context.lookup(value) : value;
      if (!(font instanceof PDFDict) || !fontEmbedded(font)) return false;
      const base = font.lookup(PDFName.of("BaseFont"));
      if (base instanceof PDFName) names.add(fontKey(base.decodeText()));
    }
  }
  const xobjects = resources.lookup(PDFName.of("XObject"));
  if (xobjects instanceof PDFDict) {
    for (const [, value] of xobjects.entries()) {
      const xobject = value instanceof PDFRef ? xobjects.context.lookup(value) : value;
      const dict = xobject && "dict" in xobject ? (xobject as { dict: PDFDict }).dict : undefined;
      if (dict?.lookup(PDFName.of("Subtype")) !== PDFName.of("Form")) continue;
      const inner = dict.lookup(PDFName.of("Resources"));
      if (!allFontsEmbedded(inner instanceof PDFDict ? inner : undefined, seen, names)) return false;
    }
  }
  return true;
}

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= SIZE_TOLERANCE_PT;
}

function stampBoxes(page: PDFPage, spec: PreflightSpec): void {
  const { x, y, width, height } = page.getMediaBox();
  const trimInset = (spec.bleedIn + spec.wrapIn) * POINTS_PER_INCH;
  const bleedInset = spec.wrapIn * POINTS_PER_INCH;
  page.setBleedBox(x + bleedInset, y + bleedInset, width - 2 * bleedInset, height - 2 * bleedInset);
  page.setTrimBox(x + trimInset, y + trimInset, width - 2 * trimInset, height - 2 * trimInset);
}

/** Check a rendered PDF against `spec`; on success return it with its Trim and Bleed boxes set. */
export async function preflight(bytes: Uint8Array, spec: PreflightSpec): Promise<PreflightResult> {
  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch {
    return { ok: false, failures: ["unreadable"] };
  }
  const failures = new Set<PreflightFailure>();
  const pages = pdf.getPages();
  if (pages.length !== spec.pageCount) failures.add("page_count");
  const seen = new Set<PDFDict>();
  const names = new Set<string>();
  for (const page of pages) {
    const { width, height } = page.getMediaBox();
    if (!close(width, spec.widthIn * POINTS_PER_INCH) || !close(height, spec.heightIn * POINTS_PER_INCH)) failures.add("page_size");
    const resources = page.node.Resources();
    if (!allFontsEmbedded(resources, seen, names)) failures.add("font_not_embedded");
  }
  for (const family of spec.requiredFonts ?? []) {
    const key = fontKey(family);
    if (![...names].some((name) => name.startsWith(key))) failures.add("font_substituted");
  }
  if (failures.size > 0) return { ok: false, failures: [...failures] };
  for (const page of pages) stampBoxes(page, spec);
  // Our own producer line only: no title, author or anything about the book in the metadata.
  pdf.setProducer("Storybook Studio");
  pdf.setCreator("Storybook Studio");
  pdf.setTitle("");
  pdf.setAuthor("");
  return { ok: true, pdf: await pdf.save({ useObjectStreams: false }) };
}
