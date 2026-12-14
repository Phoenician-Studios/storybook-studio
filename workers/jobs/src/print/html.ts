import {
  PAGE_TEXT,
  aboutTheAuthorPage,
  assertSpecMatchesLayout,
  copyrightPage,
  coverGeometry,
  interiorPageSizeIn,
  isThemeId,
  planInterior,
  printFonts,
  printSpecs,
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
import type { PrintImage, PrintRenderInput } from "@storybook-studio/db/access";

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
  readonly interior: { readonly html: string; readonly widthIn: number; readonly heightIn: number; readonly pageCount: number };
  readonly cover: { readonly html: string; readonly widthIn: number; readonly heightIn: number; readonly spineWidthIn: number };
}

/** The AI label in print (CLAUDE.md: label all AI output; interim legal positions SS-117). Icon plus text. */
export const printAiLabel = "✦ AI helper";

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

const inches = (n: number) => `${Number(n.toFixed(4))}in`;
const at = (b: Box) => `left:${inches(b.x)};top:${inches(b.y)};width:${inches(b.width)};height:${inches(b.height)}`;

function fontStack(font: keyof typeof printFonts): string {
  return `"${printFonts[font].family}", ui-rounded, system-ui, sans-serif`;
}

function styles(widthIn: number, heightIn: number, theme: Theme): string {
  return `@page{size:${inches(widthIn)} ${inches(heightIn)};margin:0}
*{box-sizing:border-box;margin:0;padding:0}
html,body{background:#fff}
.page{position:relative;width:${inches(widthIn)};height:${inches(heightIn)};overflow:hidden;break-after:page;page-break-after:always;background:#fff}
.page:last-child{break-after:auto;page-break-after:auto}
.canvas{position:absolute;top:0}
.box{position:absolute}
.pic{object-fit:cover;width:100%;height:100%;display:block}
.text{position:absolute;color:${theme.pageTextColor};font-family:${fontStack(theme.textFont)};font-size:${inches(PAGE_TEXT.fontSizeIn)};line-height:${PAGE_TEXT.lineHeight};white-space:pre-wrap;overflow-wrap:break-word}
.ai{position:absolute;font-family:${fontStack(theme.textFont)};font-size:0.14in;background:#fff;color:${theme.pageTextColor};border:0.01in solid ${theme.pageTextColor};border-radius:0.06in;padding:0.02in 0.06in}
.keepsake h1{font-family:${fontStack(theme.titleFont)};font-size:0.36in;margin-bottom:0.2in;color:${theme.pageTextColor}}
.keepsake p{font-family:${fontStack(theme.textFont)};font-size:0.2in;line-height:1.4;margin-bottom:0.12in;color:${theme.pageTextColor}}
.cover-title{font-family:${fontStack(theme.titleFont)};color:${theme.coverTextColor};font-size:0.55in;line-height:1.15;text-align:center;overflow-wrap:break-word}
.cover-text{font-family:${fontStack(theme.textFont)};color:${theme.coverTextColor};font-size:0.2in;line-height:1.4;white-space:pre-wrap;overflow-wrap:break-word}
.spine{writing-mode:vertical-rl;font-family:${fontStack(theme.titleFont)};color:${theme.coverTextColor};font-size:0.16in;display:flex;align-items:center;justify-content:center;overflow:hidden;white-space:nowrap}`;
}

function document(title: string, css: string, body: string): string {
  // No scripts, no external resources, no metadata that names anyone.
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${css}</style></head><body>${body}</body></html>`;
}

function storyPage(p: Extract<PlannedPage, { kind: "story" }>, input: PrintRenderInput): string {
  const page = input.pages[p.storyIndex];
  if (!page) throw new PrintLayoutError("story_page");
  const g = p.geometry;
  const parts: string[] = [];
  if (g.picture && page.picture) {
    parts.push(`<div class="box" style="${at(g.picture)}"><img class="pic" alt="" src="${dataUri(page.picture)}"></div>`);
    if (page.aiPicture) {
      // On the first safe area the picture reaches, so it is never trimmed off.
      const safe = g.safeBoxes.find((s) => s.x + s.width > g.picture!.x) ?? g.safeBoxes[0]!;
      parts.push(`<div class="ai" style="left:${inches(Math.max(g.picture.x, safe.x))};top:${inches(Math.max(g.picture.y, safe.y))}">${escapeHtml(printAiLabel)}</div>`);
    }
  }
  if (g.text && page.text) parts.push(`<div class="text" style="${at(g.text)}">${escapeHtml(page.text)}</div>`);
  return `<section class="page" data-kind="story"><div class="canvas" style="left:${inches(-p.offsetXIn)};width:${inches(g.bleedBox.width)};height:${inches(g.bleedBox.height)}">${parts.join("")}</div></section>`;
}

function keepsakePage(k: KeepsakePage, spec: PrintSpec, theme: Theme): string {
  const safe: Box = {
    x: spec.bleedIn + spec.safeInsetIn,
    y: spec.bleedIn + spec.safeInsetIn,
    width: spec.trimWidthIn - 2 * spec.safeInsetIn,
    height: spec.trimHeightIn - 2 * spec.safeInsetIn,
  };
  const lines = k.lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("");
  return `<section class="page keepsake" data-kind="keepsake"><div class="box" style="${at(safe)};color:${theme.pageTextColor}"><h1>${escapeHtml(k.heading)}</h1>${lines}</div></section>`;
}

function themeOf(key: string | null): Theme {
  return themes[isThemeId(key) ? key : themeIds[0]];
}

/** Build both print documents for a job. Throws `PrintLayoutError` if the book can't be laid out. */
export function buildPrintDocuments(input: PrintRenderInput, spec: PrintSpec = printSpecs[input.product]): PrintDocuments {
  assertSpecMatchesLayout(spec);
  if (spec.product !== input.product) throw new PrintLayoutError("product");
  if (input.authors.length === 0) throw new PrintLayoutError("authors");
  const theme = themeOf(input.themeKey);
  const plan = planInterior(input.pages, spec);
  if (!plan.fits) throw new PrintLayoutError("too_many_pages");

  const authors: Author[] = input.authors.map((a) => (a.kind === "child" ? { kind: "child", nickname: a.nickname, ageBand: a.ageBand } : { kind: "grown_up", displayName: a.displayName }));
  const keepsakes = {
    about_the_author: aboutTheAuthorPage(authors),
    copyright: copyrightPage({ title: input.title, authors, finishedOn: input.finishedOn, usedAiHelpers: input.usedAiHelpers }),
  } as const;

  const size = interiorPageSizeIn(spec);
  const pages = plan.pages.map((p) => {
    switch (p.kind) {
      case "story":
        return storyPage(p, input);
      case "keepsake":
        return keepsakePage(keepsakes[p.keepsake], spec, theme);
      case "blank":
        return `<section class="page" data-kind="blank"></section>`;
    }
  });
  const interiorHtml = document(input.title, styles(size.widthIn, size.heightIn, theme), pages.join(""));

  const c = coverGeometry(spec, plan.pages.length);
  const coverParts = [`<div class="box" style="${at(c.sheetBox)};background:${theme.coverColor}"></div>`];
  if (input.cover.frontImage) {
    // The front picture runs to the sheet's outer edges (bleed), never over the spine.
    const front: Box = { x: c.frontTrimBox.x, y: 0, width: c.sheetBox.width - c.frontTrimBox.x, height: c.sheetBox.height };
    coverParts.push(`<div class="box" style="${at(front)}"><img class="pic" alt="" src="${dataUri(input.cover.frontImage)}"></div>`);
  }
  const titleBox: Box = { ...c.frontSafeBox, height: c.frontSafeBox.height / 2 };
  coverParts.push(`<div class="box cover-title" style="${at(titleBox)}">${escapeHtml(input.cover.title)}</div>`);
  const back = [input.cover.backBlurb, input.cover.dedication].filter((t) => t.length > 0).join("\n\n");
  if (back) coverParts.push(`<div class="box cover-text" style="${at(c.backSafeBox)}">${escapeHtml(back)}</div>`);
  // Text on the spine only when it is wide enough to read and to print safely.
  if (c.spineWidthIn >= 0.25) coverParts.push(`<div class="box spine" style="${at(c.spineBox)}">${escapeHtml(input.cover.title)}</div>`);
  const coverHtml = document(input.title, styles(c.sheetBox.width, c.sheetBox.height, theme), `<section class="page" data-kind="cover">${coverParts.join("")}</section>`);

  return {
    spec,
    plan,
    interior: { html: interiorHtml, widthIn: size.widthIn, heightIn: size.heightIn, pageCount: plan.pages.length },
    cover: { html: coverHtml, widthIn: c.sheetBox.width, heightIn: c.sheetBox.height, spineWidthIn: c.spineWidthIn },
  };
}
