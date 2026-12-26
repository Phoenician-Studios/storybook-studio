import { readFileSync } from "node:fs";
import { pageGeometry, planInterior, printSpecs, spineWidthIn } from "@storybook-studio/book-layout";
import type { PrintRenderInput } from "@storybook-studio/db/access";
import { PDFDict, PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildPrintDocuments, escapeHtml, PrintLayoutError, printAiLabel } from "../src/print/html";
import { logoDrawing, logoViewBox } from "../src/print/logo.generated";
import { buildScreenDocument } from "../src/print/screen";
import { blockingLayoutIssues } from "../src/print/layoutChecks";
import { preflight } from "../src/print/preflight";
import { createFakeRenderer, pageCountOf } from "./print-fakes";

// Print rendering pieces (SS-97) without D1: the HTML built from the layout
// module, preflight with pdf-lib, and the browser's lifecycle (one browser per
// job, closed in finally). Browser Rendering is mocked; never called.
// Synthetic content only.

const png = { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), contentType: "image/png" };

function input(over: Partial<PrintRenderInput> = {}): PrintRenderInput {
  return {
    printJobId: "00000000-0000-4000-8000-000000000001",
    product: "softcover_8x8",
    title: "Synthetic Title",
    pages: [
      { layout: "picture_top", text: "Synthetic words <b>not markup</b> & more", picture: png, aiPicture: false },
      { layout: "spread", text: "", picture: png, aiPicture: true },
      { layout: "text_only", text: "Synthetic ending", picture: null, aiPicture: false },
    ],
    cover: { title: "Synthetic Cover", backBlurb: "Synthetic blurb", dedication: "", frontImage: png },
    themeKey: "meadow",
    authors: [{ kind: "child", nickname: "Kid Synth", ageBand: "5-8" }],
    writers: [{ kind: "child", nickname: "Kid Synth", ageBand: "5-8" }],
    illustrators: [{ kind: "child", nickname: "Kid Synth", ageBand: "5-8" }],
    finishedOn: new Date("2026-12-01T00:00:00.000Z"),
    usedAiHelpers: true,
    wordsDraftedByAi: false,
    aiMadePictures: false,
    originalArt: [],
    ...over,
  };
}

describe("print documents from the layout module", () => {
  it("has one page per planned page, the same plan the preview uses, at trim plus bleed", () => {
    const docs = buildPrintDocuments(input());
    const plan = planInterior(input().pages, printSpecs.softcover_8x8);
    expect(docs.interior.pageCount).toBe(plan.pages.length);
    expect(pageCountOf(docs.interior.html)).toBe(plan.pages.length);
    expect(docs.interior.widthIn).toBe(8.25);
    expect(docs.interior.heightIn).toBe(8.25);
    expect(pageCountOf(docs.cover.html)).toBe(1);
    expect(docs.cover.widthIn).toBeCloseTo(2 * 8 + docs.cover.spineWidthIn + 0.25, 9);
  });

  it("escapes the child's words: text, never markup", () => {
    const { html } = buildPrintDocuments(input()).interior;
    expect(html).toContain("Synthetic words &lt;b&gt;not markup&lt;/b&gt; &amp; more");
    expect(html).not.toContain("<b>not markup</b>");
    expect(escapeHtml(`"'<>&`)).toBe("&quot;&#39;&lt;&gt;&amp;");
  });

  it("places the child's drawing as the editor saved it: a whole page from the bleed corner, clipped by the picture box", () => {
    const { html } = buildPrintDocuments(input({ pages: [{ layout: "picture_top", text: "x", picture: png, aiPicture: false }] })).interior;
    const g = pageGeometry("softcover_8x8", "picture_top");
    const pic = /<div class="box" style="([^"]*)"><img class="page-pic" alt="" src="[^"]*" style="([^"]*)">/.exec(html);
    expect(pic?.[1]).toContain("overflow:hidden");
    expect(pic?.[2]).toBe(`left:${-g.picture!.x}in;top:${-g.picture!.y}in;height:${g.bleedBox.height}in`);
    // An AI version is still fitted to the box.
    const ai = buildPrintDocuments(input({ pages: [{ layout: "picture_top", text: "x", picture: png, aiPicture: true }] })).interior.html;
    expect(ai).toContain('<img class="pic"');
    expect(ai).not.toContain('class="page-pic"');
  });

  it("prints a JPEG AI version from its own stored bytes, labelled (SS-202)", () => {
    const jpeg = { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), contentType: "image/jpeg" };
    const { html } = buildPrintDocuments(input({ pages: [{ layout: "picture_top", text: "x", picture: jpeg, aiPicture: true }] })).interior;
    expect(html).toContain(`<img class="pic" alt="" src="data:image/jpeg;base64,${Buffer.from(jpeg.bytes).toString("base64")}"`);
    expect(html).toContain("data-ai-label");
  });

  it("labels an AI picture, and says so on the copyright page", () => {
    const { html } = buildPrintDocuments(input()).interior;
    expect(html.split("data-ai-label").length - 1).toBe(2); // both halves of the AI spread
    expect(html).toContain("Some pictures or words were polished with AI helpers.");
    const noAi = buildPrintDocuments(input({ pages: [{ layout: "picture_top", text: "x", picture: png, aiPicture: false }], usedAiHelpers: false })).interior.html;
    expect(noAi).not.toContain("data-ai-label");
    expect(noAi).not.toContain(printAiLabel);
  });

  // Regression (Codex review on PR #57): the right half of an AI spread placed its label at the left
  // half's coordinates, so it was clipped off the printed page. Each label must sit inside the safe
  // area of the page it is printed on.
  it("puts each half of an AI spread's label inside that printed page's safe area", () => {
    const spec = printSpecs.softcover_8x8;
    const { html } = buildPrintDocuments(input()).interior;
    const sections = html.split('<section class="page').slice(1).filter((s) => s.includes("data-ai-label"));
    expect(sections).toHaveLength(2);
    for (const section of sections) {
      const canvasLeft = Number(/class="canvas" style="left:(-?[\d.]+)in/.exec(section)?.[1]);
      const labelLeft = Number(/data-ai-label style="left:([\d.]+)in/.exec(section)?.[1]);
      const onPage = labelLeft + canvasLeft;
      expect(onPage).toBeGreaterThanOrEqual(spec.bleedIn + spec.safeInsetIn - 1e-9);
      expect(onPage).toBeLessThan(spec.bleedIn + spec.trimWidthIn - spec.safeInsetIn);
    }
  });

  // Regression (Codex review on PR #57): print named the theme fonts without their files, so the
  // browser fell back to system fonts. The documents now carry the editor's own font files inline.
  it("embeds the theme fonts inline, with the weights the editor uses, and asks preflight to find them", () => {
    const docs = buildPrintDocuments(input({ themeKey: "sunrise" })); // Fredoka titles, Atkinson text
    for (const html of [docs.interior.html, docs.cover.html]) {
      expect(html).toContain('@font-face{font-family:"Fredoka";font-style:normal;font-weight:600');
      expect(html).toContain('@font-face{font-family:"Atkinson Hyperlegible";font-style:normal;font-weight:400');
      expect(html).toContain("src:url(data:font/woff2;base64,");
      expect(html).not.toMatch(/url\((?!data:)/);
    }
    expect(docs.interior.html).toMatch(/\.text\{[^}]*font-family:"Atkinson Hyperlegible"[^}]*font-weight:400/);
    expect(docs.interior.requiredFonts).toEqual(["Fredoka", "Atkinson Hyperlegible"]);
    expect(docs.cover.requiredFonts).toEqual(["Fredoka", "Atkinson Hyperlegible"]);
    // With no back text, the byline still needs the text font (SS-92).
    const noBack = buildPrintDocuments(input({ themeKey: "sunrise", cover: { ...input().cover, backBlurb: "" } }));
    expect(noBack.cover.requiredFonts).toEqual(["Fredoka", "Atkinson Hyperlegible"]);
  });

  it("shows the spread's halves side by side: the right half starts one trim width in", () => {
    const { html } = buildPrintDocuments(input()).interior;
    expect(html).toContain('class="canvas" style="left:0in;width:16.25in');
    expect(html).toContain('class="canvas" style="left:-8in;width:16.25in');
  });

  it("marks every box of words for the overflow check: story text, keepsakes, cover title, back cover and spine", () => {
    const docs = buildPrintDocuments(input());
    expect(docs.interior.html).toMatch(/class="text" data-fit/);
    expect(docs.interior.html).toMatch(/class="box" data-fit[^>]*overflow:hidden/); // keepsakes
    expect(docs.cover.html).toMatch(/class="box cover-title" data-fit/);
    expect(docs.cover.html).toMatch(/class="box cover-text" data-fit/);
    expect(docs.cover.html).toMatch(/class="box cover-byline" data-fit/);
    const textBoxes = docs.interior.html.split('class="text"').length - 1;
    expect(docs.interior.html.split('class="text" data-fit').length - 1).toBe(textBoxes);
  });

  it("draws our logo once, on the copyright page only, from the app's own drawing (SS-223)", () => {
    const svg = readFileSync(new URL("../../../apps/web/public/brand/logo.svg", import.meta.url), "utf8");
    expect(svg).toContain(`viewBox="${logoViewBox}"`);
    expect(svg).toContain(logoDrawing);
    const docs = buildPrintDocuments(input());
    for (const html of [docs.interior.html, buildScreenDocument(input()).html]) {
      const withLogo = html.split("<section").filter((s) => s.includes("data-logo"));
      expect(withLogo).toHaveLength(1);
      expect(withLogo[0]).toContain("Made with Storybook Studio.");
    }
    // The cover is the family's own.
    expect(docs.cover.html).not.toContain("data-logo");
  });

  it("is self-contained: no scripts and nothing fetched from anywhere", () => {
    for (const html of [buildPrintDocuments(input()).interior.html, buildPrintDocuments(input()).cover.html]) {
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toMatch(/https?:\/\//i);
      expect(html).toContain("data:image/png;base64,");
    }
  });

  it("puts the book credit from page credits under the cover title, with the AI helpers when used (SS-92)", () => {
    const mia = { kind: "child", nickname: "Kid Synth", ageBand: "5-8" } as const;
    const grownUp = { kind: "grown_up", displayName: "A grown-up" } as const;
    const same = buildPrintDocuments(input()).cover.html;
    expect(same).toContain("Story and art by Kid Synth · polished with AI helpers");
    const split = buildPrintDocuments(input({ writers: [mia], illustrators: [mia, grownUp], authors: [mia, grownUp], usedAiHelpers: false })).cover.html;
    expect(split).toContain("Story by Kid Synth · Pictures by Kid Synth and A grown-up");
    expect(split).not.toContain("AI helpers");
  });

  it("names children by nickname and age band only", () => {
    const { html } = buildPrintDocuments(input()).interior;
    expect(html).toContain("Kid Synth made this book at age 5 to 8.");
  });

  it("refuses what it can't lay out: an unknown image type, no authors, too many pages, a spec for another product", () => {
    expect(() => buildPrintDocuments(input({ cover: { ...input().cover, frontImage: { bytes: png.bytes, contentType: "image/svg+xml" } } }))).toThrow(PrintLayoutError);
    expect(() => buildPrintDocuments(input({ authors: [] }))).toThrow(PrintLayoutError);
    expect(() => buildPrintDocuments(input({ pages: Array.from({ length: 24 }, () => ({ layout: "spread" as const, text: "", picture: null, aiPicture: false })) }))).toThrow(PrintLayoutError);
    expect(() => buildPrintDocuments(input(), printSpecs.hardcover_8_5x8_5)).toThrow(PrintLayoutError);
  });
});

describe("the Original art spread (SS-131)", () => {
  // Page 2 prints an AI version; its kept original goes in the spread.
  const withArt = () => input({ originalArt: [{ page: 2, picture: png }] });

  it("prints it after the story and before the keepsake pages, on facing pages, as the plan says", () => {
    const docs = buildPrintDocuments(withArt());
    const plan = planInterior(withArt().pages, printSpecs.softcover_8x8, { originalArt: 1 });
    expect(docs.interior.pageCount).toBe(plan.pages.length);
    const kinds = [...docs.interior.html.matchAll(/<section class="page[^"]*" data-kind="([a-z_]+)"/g)].map((m) => m[1]);
    // The story fills pages 1 to 4 (page 2 is a two-page spread). Page 5 is a
    // right-hand page, so a blank comes first and the spread opens on pages 6 and 7.
    expect(kinds.slice(0, 8)).toEqual(["story", "story", "story", "story", "blank", "original_art", "original_art", "keepsake"]);
    // The cover's spine is as thick as the whole interior, spread included.
    expect(docs.cover.spineWidthIn).toBe(spineWidthIn(printSpecs.softcover_8x8, plan.pages.length));
  });

  it("shows each kept original fitted whole, captioned with its page, under the heading, with no AI label", () => {
    const { html } = buildPrintDocuments(withArt()).interior;
    const spread = html.slice(html.indexOf('data-kind="original_art"'), html.indexOf('data-kind="keepsake"'));
    expect(spread).toContain("Original art");
    expect(spread).toContain("The pictures as they were first drawn.");
    expect(spread.split("data-original-art").length - 1).toBe(1);
    expect(spread).toContain('<img class="art-pic"');
    expect(spread).toContain(">Page 2<");
    expect(spread).not.toContain("data-ai-label");
  });

  it("prints nothing extra when the grown-up didn't choose it", () => {
    expect(buildPrintDocuments(input()).interior.html).not.toContain("original_art");
  });

  it("is in the parent's screen PDF too, without the press's blanks", () => {
    const doc = buildScreenDocument(withArt());
    expect(doc.html.split('data-kind="original_art"').length - 1).toBe(2);
    expect(doc.html).not.toContain('data-kind="blank"');
    expect(doc.pageCount).toBe(buildScreenDocument(input()).pageCount + 2);
  });

  it("refuses an unknown image type in the spread, like any other picture", () => {
    expect(() => buildPrintDocuments(input({ originalArt: [{ page: 2, picture: { bytes: new Uint8Array([1]), contentType: "image/svg+xml" } }] }))).toThrow(PrintLayoutError);
  });
});

describe("preflight (pdf-lib)", () => {
  const spec = { pageCount: 24, widthIn: 8.25, heightIn: 8.25, bleedIn: 0.125, wrapIn: 0 };
  const render = async (options: Parameters<typeof createFakeRenderer>[0] = {}) => {
    const docs = buildPrintDocuments(input());
    const [pdf] = await createFakeRenderer(options).render([docs.interior]);
    return pdf!.pdf;
  };

  it("passes a PDF of the right count and size, and stamps the trim and bleed boxes", async () => {
    const result = await preflight(await render(), spec);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const pdf = await PDFDocument.load(result.pdf);
    const page = pdf.getPage(0);
    expect(page.getTrimBox()).toEqual({ x: 9, y: 9, width: 576, height: 576 });
    expect(page.getBleedBox()).toEqual(page.getMediaBox());
    expect(pdf.getTitle() ?? "").toBe("");
  });

  it("stamps a hardcover's trim box inside the wrap", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([20 * 72, 10 * 72]);
    const result = await preflight(await pdf.save(), { pageCount: 1, widthIn: 20, heightIn: 10, bleedIn: 0.125, wrapIn: 0.625 });
    if (!result.ok) throw new Error("expected a pass");
    const page = (await PDFDocument.load(result.pdf)).getPage(0);
    expect(page.getTrimBox().x).toBeCloseTo(54, 6);
    expect(page.getBleedBox().x).toBeCloseTo(45, 6);
  });

  it("fails a document whose theme fonts were swapped for a fallback (regression, PR #57 review)", async () => {
    const docs = buildPrintDocuments(input());
    const required = { ...spec, requiredFonts: docs.interior.requiredFonts };
    const [substituted] = await createFakeRenderer({ fontNames: [], fallbackFont: true }).render([docs.interior]);
    expect(await preflight(substituted!.pdf, required)).toEqual({ ok: false, failures: ["font_substituted"] });
    const [themed] = await createFakeRenderer({ fallbackFont: true }).render([docs.interior]);
    expect((await preflight(themed!.pdf, required)).ok).toBe(true); // a fallback for a stray glyph is fine
  });

  it("fails a wrong page count, a wrong size, an unembedded font and an unreadable file, with codes only", async () => {
    expect(await preflight(await render({ dropLastPage: true }), spec)).toEqual({ ok: false, failures: ["page_count"] });
    expect(await preflight(await render({ widthErrorIn: 0.125 }), spec)).toEqual({ ok: false, failures: ["page_size"] });
    expect(await preflight(await render({ unembeddedFont: true }), spec)).toEqual({ ok: false, failures: ["font_not_embedded"] });
    expect(await preflight(new TextEncoder().encode("not a pdf"), spec)).toEqual({ ok: false, failures: ["unreadable"] });
  });

  it("passes a font whose descriptor carries the font file (as Chromium's subset fonts do), and a Type 0 font through its descendant", async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([8.25 * 72, 8.25 * 72]);
    page.drawText("x", { font, size: 10 });
    await font.embed(); // pdf-lib writes the font dictionary on embed
    // Give the font a descriptor with a FontFile2 stream: what an embedded TrueType font has.
    const ctx = pdf.context;
    const fontFile = ctx.register(ctx.stream(new Uint8Array([0, 1, 0, 0])));
    const descriptor = ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: "Synthetic", FontFile2: fontFile }));
    const fontDict = ctx.lookup(font.ref, PDFDict);
    fontDict.set(PDFName.of("FontDescriptor"), descriptor);
    expect(await preflight(await pdf.save(), { ...spec, pageCount: 1 })).toMatchObject({ ok: true });

    // The same font as a Type 0 font: the descriptor sits on its descendant.
    const descendant = ctx.register(ctx.obj({ Type: "Font", Subtype: "CIDFontType2", FontDescriptor: descriptor }));
    fontDict.set(PDFName.of("Subtype"), PDFName.of("Type0"));
    fontDict.delete(PDFName.of("FontDescriptor"));
    fontDict.set(PDFName.of("DescendantFonts"), ctx.obj([descendant]));
    expect(await preflight(await pdf.save(), { ...spec, pageCount: 1 })).toMatchObject({ ok: true });
  });
});

describe("the browser renderer's lifecycle (Browser Rendering mocked)", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("@cloudflare/puppeteer");
  });

  async function withMockBrowser(pdf: () => Promise<Uint8Array>, overflowing = 0, failedImages = 0) {
    const closed = { browser: 0, pages: 0, launches: 0 };
    const requests: string[] = [];
    const steps: string[] = [];
    vi.doMock("@cloudflare/puppeteer", () => ({
      default: {
        launch: async () => {
          closed.launches++;
          return {
            newPage: async () => ({
              setJavaScriptEnabled: async (on: boolean) => void steps.push(`js ${on}`),
              setRequestInterception: async () => undefined,
              on: (_event: string, handler: (r: { url(): string; continue(): Promise<void>; abort(): Promise<void> }) => void) => {
                for (const url of ["data:image/png;base64,AA==", "https://example.test/tracker.js"]) {
                  handler({ url: () => url, continue: async () => void requests.push(`continue ${url}`), abort: async () => void requests.push(`abort ${url}`) });
                }
              },
              setContent: async () => void steps.push("content"),
              evaluate: async (expression: string) => {
                if (expression.startsWith("document.fonts")) {
                  steps.push("fonts");
                  return true;
                }
                if (expression.includes("document.images")) {
                  steps.push("images");
                  return failedImages;
                }
                steps.push("measure");
                return overflowing;
              },
              pdf,
              close: async () => void closed.pages++,
            }),
            close: async () => void closed.browser++,
          };
        },
      },
    }));
    const { createBrowserRenderer } = await import("../src/print/renderer");
    return { renderer: createBrowserRenderer({ fetch } as never), closed, requests, steps };
  }

  it("uses one browser for both documents and closes it", async () => {
    const { renderer, closed, requests } = await withMockBrowser(async () => new Uint8Array([1]));
    const out = await renderer.render([
      { html: "<p>a</p>", widthIn: 1, heightIn: 1 },
      { html: "<p>b</p>", widthIn: 1, heightIn: 1 },
    ]);
    expect(out).toHaveLength(2);
    expect(out.every((o) => o.overflowingBoxes === 0 && o.failedImages === 0)).toBe(true);
    expect(closed).toEqual({ browser: 1, pages: 2, launches: 1 });
    // Only inline data is loaded; any other request is refused.
    expect(requests).toContain("continue data:image/png;base64,AA==");
    expect(requests).toContain("abort https://example.test/tracker.js");
  });

  // Regression (Codex review on PR #57): text longer than its box was clipped silently. The renderer
  // measures every data-fit box after the theme fonts load and reports how many overflow.
  it("measures the text boxes after the fonts load, with page scripts off while the content loads", async () => {
    const { renderer, steps } = await withMockBrowser(async () => new Uint8Array([1]), 2);
    const [out] = await renderer.render([{ html: "<p>a</p>", widthIn: 1, heightIn: 1 }]);
    expect(out?.overflowingBoxes).toBe(2);
    expect(steps).toEqual(["js false", "content", "js true", "fonts", "measure", "images"]);
  });

  // Regression (Codex review on PR #57): a corrupt drawing failed to decode, and the PDF printed without it.
  it("reports pictures that failed to decode, for every document", async () => {
    const { renderer } = await withMockBrowser(async () => new Uint8Array([1]), 0, 1);
    const out = await renderer.render([
      { html: "<p>interior</p>", widthIn: 1, heightIn: 1 },
      { html: "<p>cover</p>", widthIn: 1, heightIn: 1 },
    ]);
    expect(out.map((o) => o.failedImages)).toEqual([1, 1]);
  });

  it("closes the browser even when a render fails", async () => {
    const { renderer, closed } = await withMockBrowser(async () => Promise.reject(new Error("synthetic render failure")));
    await expect(renderer.render([{ html: "<p>a</p>", widthIn: 1, heightIn: 1 }])).rejects.toThrow("synthetic render failure");
    expect(closed.browser).toBe(1);
    expect(closed.pages).toBe(1);
  });
});

describe("Browser Rendering free-plan limits (SS-97)", () => {
  it("renders one book per batch, with at most 3 jobs (so 3 browsers) at once", async () => {
    const { queueSettings } = await import("../src/queues");
    expect(queueSettings["print-render"].maxBatchSize).toBe(1);
    expect(queueSettings["print-render"].maxConcurrency).toBeGreaterThanOrEqual(1);
    expect(queueSettings["print-render"].maxConcurrency).toBeLessThanOrEqual(3);
  });
});

describe("the generated print fonts", () => {
  it("match the @fontsource files the editor self-hosts (run scripts/generate-print-fonts.mjs after an upgrade)", async () => {
    const { buildFontFaces } = await import("../scripts/generate-print-fonts.mjs");
    const { printFontFaces } = await import("../src/print/fonts.generated");
    expect(printFontFaces).toEqual(buildFontFaces());
    expect(new Set(printFontFaces.map((f) => `${f.family} ${f.weight}`))).toEqual(
      new Set(["Fredoka 500", "Fredoka 600", "Atkinson Hyperlegible 400", "Atkinson Hyperlegible 700"]),
    );
  });
});

describe("print checks on what is about to print (SS-95)", () => {
  const be32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const sized = (w: number, h: number) => ({
    bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...be32(w), ...be32(h), 8, 6, 0, 0, 0]),
    contentType: "image/png",
  });
  const spec = printSpecs.softcover_8x8;

  it("passes whole-page drawings at 300 DPI, and only warns about what it can't measure", () => {
    // The softcover page with bleed is 8.25 in: 2475 px. The 4-byte `png` has no readable size: a warning only.
    const pages = [{ layout: "picture_top" as const, text: "x", picture: sized(2475, 2475), aiPicture: false }];
    expect(blockingLayoutIssues(input({ pages }), spec)).toEqual([]);
    expect(blockingLayoutIssues(input(), spec)).toEqual([]);
  });

  it("blocks a picture too small to print clearly, a fitted AI picture or the front cover alike", () => {
    expect(blockingLayoutIssues(input({ pages: [{ layout: "picture_top", text: "x", picture: sized(400, 400), aiPicture: false }] }), spec)).toEqual(["very_low_resolution"]);
    expect(blockingLayoutIssues(input({ pages: [{ layout: "picture_top", text: "x", picture: sized(1024, 1024), aiPicture: true }] }), spec)).toEqual(["very_low_resolution"]);
    expect(blockingLayoutIssues(input({ pages: [{ layout: "text_only", text: "x", picture: null, aiPicture: false }], cover: { ...input().cover, frontImage: sized(300, 300) } }), spec)).toEqual([
      "very_low_resolution",
    ]);
  });

  it("checks the Original art spread's drawings too (SS-131), each at its size in the spread", () => {
    const pages = [{ layout: "picture_top" as const, text: "x", picture: sized(2475, 2475), aiPicture: true }];
    expect(blockingLayoutIssues(input({ pages, originalArt: [{ page: 1, picture: sized(2475, 2475) }] }), spec)).toEqual([]);
    expect(blockingLayoutIssues(input({ pages, originalArt: [{ page: 1, picture: sized(100, 100) }] }), spec)).toEqual(["very_low_resolution"]);
  });

  it("doesn't block on warnings: a softer picture or an empty page", () => {
    const pages = [
      { layout: "picture_top" as const, text: "x", picture: sized(2000, 2000), aiPicture: false },
      { layout: "text_only" as const, text: "", picture: null, aiPicture: false },
    ];
    expect(blockingLayoutIssues(input({ pages }), spec)).toEqual([]);
  });
});
