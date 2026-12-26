import {
  PAGE_TEXT,
  aboutTheAuthorPage,
  assertSpecMatchesLayout,
  backCoverText,
  bookCreditLine,
  COPYRIGHT_LOGO,
  COVER_TYPE,
  coverBylineBox,
  coverTitleBox,
  copyrightPage,
  coverGeometry,
  interiorPageSizeIn,
  isThemeId,
  ORIGINAL_ART_TEXT,
  originalArtCaption,
  originalArtPageLayout,
  planInterior,
  printFonts,
  printFontWeights,
  printSpecs,
  spineTextFits,
  themeIds,
  themes,
  type Author,
  type Box,
  type InteriorPlan,
  type KeepsakePage,
  type PlannedPage,
  type PrintSpec,
  type Theme,
} from "@storybook-studio/book-layout";
import type { PrintBookContent, PrintImage, PrintRenderInput } from "@storybook-studio/db/access";
import { printFontFaces } from "./fonts.generated";
import { logoDrawing, logoViewBox } from "./logo.generated";

// The print files' HTML (SS-97), built only from packages/book-layout: the
// page boxes (`pageGeometry`), the page order (`planInterior`), the cover
// (`coverGeometry`) and the keepsake pages, the same module the editor and
// the preview (SS-94) use, so print matches the preview page for page. All
// sizes are CSS inches from the bleed edge, as in the layout module.
//
// Self-contained: pictures are inline data URIs and nothing is fetched (the
// renderer also blocks every request), so no third party sees a child's work.
// The child's words go in as text, escaped, never as markup.

export class PrintLayoutError extends Error {
  override readonly name = "PrintLayoutError";
}

/** The two documents of one print job, with what preflight must find in each. */
export interface PrintDocuments {
  readonly spec: PrintSpec;
  readonly plan: InteriorPlan;
  readonly interior: {
    readonly html: string;
    readonly widthIn: number;
    readonly heightIn: number;
    readonly pageCount: number;
    /** Font families preflight must find embedded: the theme's, never a substitute. */
    readonly requiredFonts: readonly string[];
  };
  readonly cover: {
    readonly html: string;
    readonly widthIn: number;
    readonly heightIn: number;
    readonly spineWidthIn: number;
    readonly requiredFonts: readonly string[];
  };
}

/**
 * The AI label in print (CLAUDE.md: label all AI output; interim legal
 * positions SS-117): an icon plus text. The icon is drawn in CSS (`.ai-icon`),
 * so no glyph falls back to a font outside the theme.
 */
export const printAiLabel = "AI helper";

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

/** Only image types a print file may embed; anything else is refused rather than passed to the browser. */
const imageTypes = new Set(["image/png", "image/jpeg", "image/webp"]);

function dataUri(image: PrintImage): string {
  if (!imageTypes.has(image.contentType)) throw new PrintLayoutError("image_type");
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < image.bytes.length; i += chunk) binary += String.fromCharCode(...image.bytes.subarray(i, i + chunk));
  return `data:${image.contentType};base64,${btoa(binary)}`;
}

export const inches = (n: number) => `${Number(n.toFixed(4))}in`;
export const at = (b: Box) => `left:${inches(b.x)};top:${inches(b.y)};width:${inches(b.width)};height:${inches(b.height)}`;

function fontStack(font: keyof typeof printFonts): string {
  return `"${printFonts[font].family}", ui-rounded, system-ui, sans-serif`;
}

/** The weights the editor loads (apps/web/app/(editor)/layout.tsx): body text and titles, per font. */
const fontWeights = printFontWeights;

/**
 * The theme fonts, inline (fonts.generated.ts, from the @fontsource files the
 * editor self-hosts), so print sets text in the same fonts as the editor and
 * the preview, and the renderer never has to fetch one.
 */
function fontFaces(): string {
  return printFontFaces
    .map(
      (f) =>
        `@font-face{font-family:"${f.family}";font-style:normal;font-weight:${f.weight};font-display:block;src:url(data:font/woff2;base64,${f.woff2}) format("woff2");unicode-range:${f.unicodeRange}}`,
    )
    .join("\n");
}

export function styles(widthIn: number, heightIn: number, theme: Theme): string {
  return `${fontFaces()}
@page{size:${inches(widthIn)} ${inches(heightIn)};margin:0}
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:#fff}
.page{position:relative;width:${inches(widthIn)};height:${inches(heightIn)};overflow:hidden;break-after:page;page-break-after:always;background:#fff}
.page:last-child{break-after:auto;page-break-after:auto}
.canvas{position:absolute;top:0}
.box{position:absolute}
.pic{object-fit:cover;width:100%;height:100%;display:block}
.page-pic{position:absolute;width:auto;max-width:none;display:block}
.text{position:absolute;overflow:hidden;color:${theme.pageTextColor};font-family:${fontStack(theme.textFont)};font-weight:${fontWeights[theme.textFont].text};font-size:${inches(PAGE_TEXT.fontSizeIn)};line-height:${PAGE_TEXT.lineHeight};white-space:pre-wrap;overflow-wrap:break-word}
.ai{position:absolute;display:flex;align-items:center;gap:0.05in;font-family:${fontStack(theme.textFont)};font-weight:${fontWeights[theme.textFont].title};font-size:0.14in;background:#fff;color:${theme.pageTextColor};border:0.01in solid ${theme.pageTextColor};border-radius:0.06in;padding:0.02in 0.06in}
.ai-icon{width:0.1in;height:0.1in;border-radius:50%;border:0.02in solid ${theme.pageTextColor};flex:none}
.art-pic{object-fit:contain;width:100%;height:100%;display:block}
.art-heading{font-family:${fontStack(theme.titleFont)};font-weight:${fontWeights[theme.titleFont].title};font-size:${inches(ORIGINAL_ART_TEXT.headingSizeIn)};line-height:1.2;color:${theme.pageTextColor}}
.art-subtitle{font-family:${fontStack(theme.textFont)};font-weight:${fontWeights[theme.textFont].text};font-size:${inches(ORIGINAL_ART_TEXT.subtitleSizeIn)};line-height:1.4;color:${theme.pageTextColor}}
.art-caption{font-family:${fontStack(theme.textFont)};font-weight:${fontWeights[theme.textFont].text};font-size:${inches(ORIGINAL_ART_TEXT.captionSizeIn)};line-height:1.4;text-align:center;color:${theme.pageTextColor};overflow:hidden;white-space:nowrap}
.keepsake .box[data-fit]{display:flex;flex-direction:column}
.keepsake .logo{flex:0 1 ${inches(COPYRIGHT_LOGO.heightIn)};min-height:0;width:${inches(COPYRIGHT_LOGO.widthIn)};margin-top:auto}
.keepsake h1{font-family:${fontStack(theme.titleFont)};font-weight:${fontWeights[theme.titleFont].title};font-size:0.36in;margin-bottom:0.2in;color:${theme.pageTextColor}}
.keepsake p{font-family:${fontStack(theme.textFont)};font-weight:${fontWeights[theme.textFont].text};font-size:0.2in;line-height:1.4;margin-bottom:0.12in;color:${theme.pageTextColor}}
.cover-title{font-family:${fontStack(theme.titleFont)};font-weight:${fontWeights[theme.titleFont].title};color:${theme.coverTextColor};font-size:${inches(COVER_TYPE.title.fontSizeIn)};line-height:${COVER_TYPE.title.lineHeight};text-align:center;overflow-wrap:break-word}
.cover-text{font-family:${fontStack(theme.textFont)};font-weight:${fontWeights[theme.textFont].text};color:${theme.coverTextColor};font-size:${inches(COVER_TYPE.backText.fontSizeIn)};line-height:${COVER_TYPE.backText.lineHeight};white-space:pre-wrap;overflow-wrap:break-word}
.cover-byline{font-family:${fontStack(theme.textFont)};font-weight:${fontWeights[theme.textFont].text};color:${theme.coverTextColor};font-size:${inches(COVER_TYPE.byline.fontSizeIn)};line-height:${COVER_TYPE.byline.lineHeight};text-align:center;overflow-wrap:break-word}
.spine{writing-mode:vertical-rl;font-family:${fontStack(theme.titleFont)};font-weight:${fontWeights[theme.titleFont].title};color:${theme.coverTextColor};font-size:${inches(COVER_TYPE.spine.fontSizeIn)};display:flex;align-items:center;justify-content:center;overflow:hidden;white-space:nowrap}`;
}

export function htmlDocument(title: string, css: string, body: string): string {
  // No scripts, no external resources, no metadata that names anyone.
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${css}</style></head><body>${body}</body></html>`;
}

/** A story page's canvas (bleed box coordinates), for a print page or a screen page (SS-104). */
export function storyCanvas(p: Extract<PlannedPage, { kind: "story" }>, input: PrintBookContent): string {
  const page = input.pages[p.storyIndex];
  if (!page) throw new PrintLayoutError("story_page");
  const g = p.geometry;
  const parts: string[] = [];
  if (g.picture && page.picture) {
    // The child's drawing is saved as a whole page (SS-73): 300 DPI from the
    // page's top-left bleed corner, at the page's height, at least as wide as
    // the page. It's placed at that origin and scale, and the picture box only
    // clips it, exactly as the editor shows it. An AI version is fitted to the
    // box as before (its image shape isn't the page's; see SS-97 comments).
    const img = page.aiPicture
      ? `<img class="pic" alt="" src="${dataUri(page.picture)}">`
      : `<img class="page-pic" alt="" src="${dataUri(page.picture)}" style="left:${inches(-g.picture.x)};top:${inches(-g.picture.y)};height:${inches(g.bleedBox.height)}">`;
    parts.push(`<div class="box" style="${at(g.picture)};overflow:hidden">${img}</div>`);
    if (page.aiPicture) {
      // Inside the safe area of the page being printed: a spread's right half shows its second safe box,
      // so each printed half carries its own label and neither is trimmed or clipped.
      const safe = g.safeBoxes[p.half === "right" ? 1 : 0] ?? g.safeBoxes[0]!;
      const x = Math.max(g.picture.x, safe.x);
      const y = Math.max(g.picture.y, safe.y);
      parts.push(`<div class="ai" data-ai-label style="left:${inches(x)};top:${inches(y)}"><span class="ai-icon"></span>${escapeHtml(printAiLabel)}</div>`);
    }
  }
  if (g.text && page.text) parts.push(`<div class="text" data-fit style="${at(g.text)}">${escapeHtml(page.text)}</div>`);
  return `<div class="canvas" style="left:${inches(-p.offsetXIn)};width:${inches(g.bleedBox.width)};height:${inches(g.bleedBox.height)}">${parts.join("")}</div>`;
}

function storyPage(p: Extract<PlannedPage, { kind: "story" }>, input: PrintBookContent): string {
  return `<section class="page" data-kind="story">${storyCanvas(p, input)}</section>`;
}

/** Our logo on the copyright page (SS-223): an inline drawing with outlined lettering, so no font and no fetch. */
const copyrightLogo = `<svg class="logo" data-logo aria-hidden="true" viewBox="${logoViewBox}" preserveAspectRatio="xMinYMax meet">${logoDrawing}</svg>`;

/** A keepsake page's text box (bleed box coordinates), for a print page or a screen page (SS-104). */
export function keepsakeBox(k: KeepsakePage, spec: PrintSpec, theme: Theme): string {
  const safe: Box = {
    x: spec.bleedIn + spec.safeInsetIn,
    y: spec.bleedIn + spec.safeInsetIn,
    width: spec.trimWidthIn - 2 * spec.safeInsetIn,
    height: spec.trimHeightIn - 2 * spec.safeInsetIn,
  };
  const lines = k.lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("");
  return `<div class="box" data-fit style="${at(safe)};overflow:hidden;color:${theme.pageTextColor}"><h1>${escapeHtml(k.heading)}</h1>${lines}${k.kind === "copyright" ? copyrightLogo : ""}</div>`;
}

/**
 * One page of the "Original art" spread (SS-131), in the page's bleed box
 * coordinates, for a print page or a screen page: the heading on the left
 * page, then each kept original fitted whole into its cell, captioned with
 * its page. These are the child's own drawings, never AI output, so they
 * carry no AI label.
 */
export function originalArtBox(p: Extract<PlannedPage, { kind: "original_art" }>, input: PrintBookContent, spec: PrintSpec): string {
  const layout = originalArtPageLayout(spec, p.side, p.items.length);
  const parts: string[] = [];
  if (layout.heading) {
    parts.push(
      `<div class="box" style="${at(layout.heading)};overflow:hidden"><div class="art-heading">${escapeHtml(ORIGINAL_ART_TEXT.heading)}</div><div class="art-subtitle">${escapeHtml(ORIGINAL_ART_TEXT.subtitle)}</div></div>`,
    );
  }
  p.items.forEach((item, j) => {
    const drawing = input.originalArt[item];
    const cell = layout.cells[j];
    if (!drawing || !cell) throw new PrintLayoutError("original_art");
    parts.push(`<div class="box" data-original-art style="${at(cell.picture)}"><img class="art-pic" alt="" src="${dataUri(drawing.picture)}"></div>`);
    parts.push(`<div class="box art-caption" style="${at(cell.caption)}">${escapeHtml(originalArtCaption(drawing.page))}</div>`);
  });
  return parts.join("");
}

function keepsakePage(k: KeepsakePage, spec: PrintSpec, theme: Theme): string {
  return `<section class="page keepsake" data-kind="keepsake">${keepsakeBox(k, spec, theme)}</section>`;
}

export function themeOf(key: string | null): Theme {
  return themes[isThemeId(key) ? key : themeIds[0]];
}

/** The one-piece cover's parts (sheet coordinates); empty strings for parts the book doesn't have. */
export interface CoverPieces {
  readonly background: string;
  readonly frontImage: string;
  readonly title: string;
  readonly byline: string;
  readonly backText: string;
  readonly spine: string;
}

/** The cover's parts, shared by the print cover (one sheet) and the screen PDF's front and back pages (SS-104). */
export function coverPieces(input: PrintBookContent, c: ReturnType<typeof coverGeometry>, theme: Theme): CoverPieces {
  const background = `<div class="box" style="${at(c.sheetBox)};background:${theme.coverColor}"></div>`;
  let frontImage = "";
  if (input.cover.frontImage) {
    // The front picture runs to the sheet's outer edges (bleed), never over the spine.
    const front: Box = { x: c.frontTrimBox.x, y: 0, width: c.sheetBox.width - c.frontTrimBox.x, height: c.sheetBox.height };
    frontImage = `<div class="box" style="${at(front)}"><img class="pic" alt="" src="${dataUri(input.cover.frontImage)}"></div>`;
  }
  const title = `<div class="box cover-title" data-fit style="${at(coverTitleBox(c))};overflow:hidden">${escapeHtml(input.cover.title)}</div>`;
  // The book credit under the title (SS-92): generated from page credits and the AI-use log, never typed in.
  const toAuthor = (a: PrintBookContent["authors"][number]): Author =>
    a.kind === "child" ? { kind: "child", nickname: a.nickname, ageBand: a.ageBand } : { kind: "grown_up", displayName: a.displayName };
  const credit = bookCreditLine({ writers: input.writers.map(toAuthor), illustrators: input.illustrators.map(toAuthor), polishedWithAiHelpers: input.usedAiHelpers, wordsDraftedByAi: input.wordsDraftedByAi, aiMadePictures: input.aiMadePictures });
  const byline = `<div class="box cover-byline" data-fit style="${at(coverBylineBox(c))};overflow:hidden">${escapeHtml(credit)}</div>`;
  const back = backCoverText(input.cover.backBlurb, input.cover.dedication);
  const backText = back ? `<div class="box cover-text" data-fit style="${at(c.backSafeBox)};overflow:hidden">${escapeHtml(back)}</div>` : "";
  // Text on the spine only when it is wide enough to read and to print safely.
  const spine = spineTextFits(c.spineWidthIn) ? `<div class="box spine" data-fit style="${at(c.spineBox)}">${escapeHtml(input.cover.title)}</div>` : "";
  return { background, frontImage, title, byline, backText, spine };
}

/** Build both print documents for a job. Throws `PrintLayoutError` if the book can't be laid out. */
export function buildPrintDocuments(input: PrintRenderInput, spec: PrintSpec = printSpecs[input.product]): PrintDocuments {
  assertSpecMatchesLayout(spec);
  if (spec.product !== input.product) throw new PrintLayoutError("product");
  if (input.authors.length === 0) throw new PrintLayoutError("authors");
  const theme = themeOf(input.themeKey);
  const plan = planInterior(input.pages, spec, { originalArt: input.originalArt.length });
  if (!plan.fits) throw new PrintLayoutError("too_many_pages");

  const authors: Author[] = input.authors.map((a) => (a.kind === "child" ? { kind: "child", nickname: a.nickname, ageBand: a.ageBand } : { kind: "grown_up", displayName: a.displayName }));
  const keepsakes = {
    about_the_author: aboutTheAuthorPage(authors),
    copyright: copyrightPage({ title: input.title, authors, finishedOn: input.finishedOn, usedAiHelpers: input.usedAiHelpers, wordsDraftedByAi: input.wordsDraftedByAi, aiMadePictures: input.aiMadePictures }),
  } as const;

  const size = interiorPageSizeIn(spec);
  const pages = plan.pages.map((p) => {
    switch (p.kind) {
      case "story":
        return storyPage(p, input);
      case "original_art":
        return `<section class="page" data-kind="original_art">${originalArtBox(p, input, spec)}</section>`;
      case "keepsake":
        return keepsakePage(keepsakes[p.keepsake], spec, theme);
      case "blank":
        return `<section class="page" data-kind="blank"></section>`;
    }
  });
  const interiorHtml = htmlDocument(input.title, styles(size.widthIn, size.heightIn, theme), pages.join(""));

  const c = coverGeometry(spec, plan.pages.length);
  const piece = coverPieces(input, c, theme);
  const coverParts = [piece.background, piece.frontImage, piece.title, piece.byline, piece.backText, piece.spine];
  const coverHtml = htmlDocument(input.title, styles(c.sheetBox.width, c.sheetBox.height, theme), `<section class="page" data-kind="cover">${coverParts.join("")}</section>`);

  // Every interior has keepsake pages (a title in the title font, lines in the text font).
  const interiorFonts = [...new Set([printFonts[theme.titleFont].family, printFonts[theme.textFont].family])];
  const coverFonts = [
    ...new Set([
      ...(input.cover.title.trim() ? [printFonts[theme.titleFont].family] : []),
      // The byline is always there, in the text font.
      printFonts[theme.textFont].family,
    ]),
  ];
  return {
    spec,
    plan,
    interior: { html: interiorHtml, widthIn: size.widthIn, heightIn: size.heightIn, pageCount: plan.pages.length, requiredFonts: interiorFonts },
    cover: { html: coverHtml, widthIn: c.sheetBox.width, heightIn: c.sheetBox.height, spineWidthIn: c.spineWidthIn, requiredFonts: coverFonts },
  };
}
