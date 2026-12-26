import {
  aboutTheAuthorPage,
  assertSpecMatchesLayout,
  copyrightPage,
  coverGeometry,
  interiorPageSizeIn,
  planInterior,
  printFonts,
  printSpecs,
  type Author,
  type PrintSpec,
} from "@storybook-studio/book-layout";
import type { PrintBookContent } from "@storybook-studio/db/access";
import { coverPieces, htmlDocument, inches, keepsakeBox, originalArtBox, PrintLayoutError, storyCanvas, styles, themeOf } from "./html";

// The parent's screen PDF of a book (SS-104; product plan §5 Digital). Built
// from the same pieces as the print files (./html.ts, packages/book-layout),
// so it reads exactly like the flipbook preview and the printed book, but
// made for a screen rather than a press:
//
// - every page is the trimmed page: no bleed, no hardcover wrap;
// - the cover is two pages, the front first and the back last, not one
//   sheet with a spine;
// - the press's padding pages (blank pages to fill a signature) are left out;
// - the AI labels, the credits, the "Original art" spread (SS-131) and the
//   keepsake pages stay exactly as in print (CLAUDE.md: label all AI output).
//
// Self-contained like the print files: pictures and fonts inline, nothing
// fetched, the words escaped.

/** The page size the screen PDF uses: the square hardcover's trim, as the flipbook preview shows by default. */
export const screenPdfProduct = "hardcover_8_5x8_5" as const;

export interface ScreenDocument {
  readonly html: string;
  readonly widthIn: number;
  readonly heightIn: number;
  readonly pageCount: number;
  readonly requiredFonts: readonly string[];
}

/** One trimmed page: the given content, drawn in its own coordinates and shifted so the trim box fills the page. */
function trimmedPage(kind: string, offsetXIn: number, offsetYIn: number, widthIn: number, heightIn: number, content: string, extraClass = ""): string {
  const cls = extraClass ? `page ${extraClass}` : "page";
  return `<section class="${cls}" data-kind="${kind}"><div class="box" style="left:${inches(-offsetXIn)};top:${inches(-offsetYIn)};width:${inches(widthIn)};height:${inches(heightIn)}">${content}</div></section>`;
}

/**
 * Build the screen PDF's one document: front cover, the story and keepsake
 * pages in reading order, back cover, each the size of the trimmed page.
 * Throws `PrintLayoutError` if the book can't be laid out.
 */
export function buildScreenDocument(input: PrintBookContent, spec: PrintSpec = printSpecs[screenPdfProduct]): ScreenDocument {
  assertSpecMatchesLayout(spec);
  if (input.authors.length === 0) throw new PrintLayoutError("authors");
  const theme = themeOf(input.themeKey);
  const plan = planInterior(input.pages, spec, { originalArt: input.originalArt.length });
  if (!plan.fits) throw new PrintLayoutError("too_many_pages");

  const authors: Author[] = input.authors.map((a) =>
    a.kind === "child" ? { kind: "child", nickname: a.nickname, ageBand: a.ageBand } : { kind: "grown_up", displayName: a.displayName },
  );
  const keepsakes = {
    about_the_author: aboutTheAuthorPage(authors),
    copyright: copyrightPage({
      title: input.title,
      authors,
      finishedOn: input.finishedOn,
      usedAiHelpers: input.usedAiHelpers,
      wordsDraftedByAi: input.wordsDraftedByAi,
      aiMadePictures: input.aiMadePictures,
    }),
  } as const;

  const { trimWidthIn: w, trimHeightIn: h, bleedIn: b } = spec;
  const interior = interiorPageSizeIn(spec);
  const c = coverGeometry(spec, plan.pages.length);
  const cover = coverPieces(input, c, theme);
  const sheet = c.sheetBox;

  const pages: string[] = [];
  pages.push(trimmedPage("cover-front", c.frontTrimBox.x, c.frontTrimBox.y, sheet.width, sheet.height, cover.background + cover.frontImage + cover.title + cover.byline));
  for (const p of plan.pages) {
    if (p.kind === "story") pages.push(trimmedPage("story", b, b, interior.widthIn, interior.heightIn, storyCanvas(p, input)));
    else if (p.kind === "original_art") pages.push(trimmedPage("original_art", b, b, interior.widthIn, interior.heightIn, originalArtBox(p, input, spec)));
    else if (p.kind === "keepsake") pages.push(trimmedPage("keepsake", b, b, interior.widthIn, interior.heightIn, keepsakeBox(keepsakes[p.keepsake], spec, theme), "keepsake"));
    // "blank": the press's padding; a screen copy leaves it out.
  }
  pages.push(trimmedPage("cover-back", c.backTrimBox.x, c.backTrimBox.y, sheet.width, sheet.height, cover.background + cover.backText));

  // The keepsake pages always set a title and lines; the cover byline is always there.
  const requiredFonts = [...new Set([printFonts[theme.titleFont].family, printFonts[theme.textFont].family])];
  return {
    html: htmlDocument(input.title, styles(w, h, theme), pages.join("")),
    widthIn: w,
    heightIn: h,
    pageCount: pages.length,
    requiredFonts,
  };
}
