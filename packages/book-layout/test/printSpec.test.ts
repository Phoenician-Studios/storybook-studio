import { describe, expect, it } from "vitest";
import {
  BLEED_IN,
  PRINT_DPI,
  PRINTED_PAGES,
  PrintSpecMismatchError,
  SAFE_INSET_IN,
  assertSpecMatchesLayout,
  contains,
  coverGeometry,
  interimPrintSpec,
  interiorPageSizeIn,
  pageGeometry,
  planInterior,
  printSpecs,
  spineWidthIn,
  trimIds,
  type LayoutId,
} from "../src";

describe("print specs (SS-97, interim until the vendor is chosen)", () => {
  it.each(trimIds)("%s: 300 DPI, 0.125 in bleed, the layout's safe area, marked interim", (trim) => {
    const spec = printSpecs[trim];
    expect(spec.product).toBe(trim);
    expect(spec.dpi).toBe(PRINT_DPI);
    expect(spec.bleedIn).toBe(0.125);
    expect(spec.safeInsetIn).toBe(SAFE_INSET_IN);
    expect(spec.interim).toBe(true);
    expect(spec.vendor).toBeNull();
    expect(spec.pages).toEqual({ min: PRINTED_PAGES.min, max: PRINTED_PAGES.max, multipleOf: 2 });
    expect(() => assertSpecMatchesLayout(spec)).not.toThrow();
  });

  it("defaults to a square trim", () => {
    expect(interimPrintSpec.trimWidthIn).toBe(interimPrintSpec.trimHeightIn);
    expect(interimPrintSpec.product).toBe("hardcover_8_5x8_5");
  });

  it("refuses a swapped-in spec that disagrees with the page layout module", () => {
    expect(() => assertSpecMatchesLayout({ ...interimPrintSpec, bleedIn: 0.25 })).toThrow(PrintSpecMismatchError);
    expect(() => assertSpecMatchesLayout({ ...interimPrintSpec, safeInsetIn: 0.25 })).toThrow(PrintSpecMismatchError);
    expect(() => assertSpecMatchesLayout({ ...interimPrintSpec, trimWidthIn: 8 })).toThrow(PrintSpecMismatchError);
  });

  it("interior pages are the trim plus bleed on every edge, the same box the layout module gives", () => {
    for (const trim of trimIds) {
      const size = interiorPageSizeIn(printSpecs[trim]);
      const g = pageGeometry(trim, "picture_top");
      expect(size).toEqual({ widthIn: g.bleedBox.width, heightIn: g.bleedBox.height });
      expect(size.widthIn).toBe(printSpecs[trim].trimWidthIn + 2 * BLEED_IN);
    }
  });
});

describe("spine and cover", () => {
  it("grows the spine with the page count, with the hardcover's board allowance", () => {
    const soft = printSpecs.softcover_8x8;
    const hard = printSpecs.hardcover_8_5x8_5;
    expect(spineWidthIn(soft, 24)).toBe(0.125); // the minimum
    expect(spineWidthIn(soft, 100)).toBe(0.25);
    expect(spineWidthIn(hard, 24)).toBe(0.31);
    expect(spineWidthIn(hard, 32)).toBe(0.33);
    expect(spineWidthIn(hard, 32)).toBeGreaterThan(spineWidthIn(hard, 24));
    expect(() => spineWidthIn(soft, 0)).toThrow(RangeError);
    expect(() => spineWidthIn(soft, 2.5)).toThrow(RangeError);
  });

  it.each(trimIds)("%s: back, spine and front sit side by side inside the sheet, text inside the trim", (trim) => {
    const spec = printSpecs[trim];
    const c = coverGeometry(spec, 24);
    const edge = spec.bleedIn + spec.coverWrapIn;
    expect(c.sheetBox.width).toBeCloseTo(2 * spec.trimWidthIn + c.spineWidthIn + 2 * edge, 9);
    expect(c.sheetBox.height).toBeCloseTo(spec.trimHeightIn + 2 * edge, 9);
    for (const b of [c.backTrimBox, c.spineBox, c.frontTrimBox]) expect(contains(c.sheetBox, b)).toBe(true);
    expect(c.backTrimBox.x + c.backTrimBox.width).toBeCloseTo(c.spineBox.x, 9);
    expect(c.spineBox.x + c.spineBox.width).toBeCloseTo(c.frontTrimBox.x, 9);
    expect(contains(c.frontTrimBox, c.frontSafeBox)).toBe(true);
    expect(contains(c.backTrimBox, c.backSafeBox)).toBe(true);
  });
});

describe("the interior plan (shared with the flipbook preview, SS-94)", () => {
  const spec = printSpecs.softcover_8x8;
  const story = (layouts: readonly LayoutId[]) => layouts.map((layout) => ({ layout }));

  it("puts the story pages in order, then the keepsake pages, then blanks up to the minimum", () => {
    const plan = planInterior(story(Array<LayoutId>(12).fill("picture_top")), spec);
    expect(plan.pages).toHaveLength(24);
    expect(plan.pages.slice(0, 12).map((p) => (p.kind === "story" ? p.storyIndex : -1))).toEqual([...Array(12).keys()]);
    expect(plan.pages[12]).toEqual({ kind: "keepsake", keepsake: "about_the_author" });
    expect(plan.pages[13]).toEqual({ kind: "keepsake", keepsake: "copyright" });
    expect(plan.pages[14]).toEqual({ kind: "blank", reason: "fill" });
    expect(plan.pages.slice(14).every((p) => p.kind === "blank")).toBe(true);
    expect(plan).toMatchObject({ storyPrintedPages: 12, blankPages: 10, fits: true });
  });

  it("splits a spread into its left and right halves, each starting where its half of the spread starts", () => {
    const plan = planInterior(story(["picture_top", "spread", "text_only"]), spec);
    const [first, left, right, last] = plan.pages;
    expect(first).toMatchObject({ kind: "story", storyIndex: 0, offsetXIn: 0 });
    expect(left).toMatchObject({ kind: "story", storyIndex: 1, half: "left", offsetXIn: 0 });
    expect(right).toMatchObject({ kind: "story", storyIndex: 1, half: "right", offsetXIn: spec.trimWidthIn });
    expect(last).toMatchObject({ kind: "story", storyIndex: 2 });
    expect(plan.storyPrintedPages).toBe(4);
  });

  // Regression (Codex review on PR #57): a spread starting on a right-hand page printed its halves on the
  // two sides of one leaf. Page 1 is a right-hand page, so a left half must sit at an odd 0-based index.
  it("opens every spread on facing pages, with an alignment blank first when it would start on a right-hand page", () => {
    const leftHalves = (layouts: readonly LayoutId[]) =>
      planInterior(story(layouts), spec).pages.flatMap((p, i) => (p.kind === "story" && p.half === "left" ? [i] : []));

    const first = planInterior(story(["spread", "picture_top"]), spec);
    expect(first.pages[0]).toEqual({ kind: "blank", reason: "alignment" });
    expect(first.pages[1]).toMatchObject({ kind: "story", storyIndex: 0, half: "left" });
    expect(first.pages[2]).toMatchObject({ kind: "story", storyIndex: 0, half: "right" });
    expect(first.storyPrintedPages).toBe(4);

    for (const layouts of [
      ["spread"],
      ["picture_top", "picture_top", "spread"],
      ["spread", "spread"],
      ["picture_top", "spread", "spread", "text_only", "spread"],
    ] as const) {
      const indexes = leftHalves(layouts);
      expect(indexes.length).toBe(layouts.filter((l) => l === "spread").length);
      for (const i of indexes) expect(i % 2, layouts.join(",")).toBe(1);
    }
    // A spread already on a left-hand page needs no blank.
    expect(planInterior(story(["picture_top", "spread"]), spec).pages.slice(0, 3).some((p) => p.kind === "blank")).toBe(false);
  });

  it("counts alignment blanks in the page limits (and so the spine)", () => {
    // 15 spreads: 30 story pages plus alignment blanks plus 2 keepsakes is over 32.
    const plan = planInterior(story(Array<LayoutId>(15).fill("spread")), spec);
    expect(plan.pages.filter((p) => p.kind === "blank" && p.reason === "alignment").length).toBeGreaterThan(0);
    expect(plan.fits).toBe(false);
    const fits = planInterior(story(["spread", "picture_top"]), spec);
    expect(fits.pages).toHaveLength(24);
    expect(fits.blankPages).toBe(24 - 3 - 2);
  });

  it("pads to an even page count and says when a book is too long", () => {
    const odd = planInterior(story(Array<LayoutId>(23).fill("text_only")), spec);
    expect(odd.pages.length % 2).toBe(0);
    expect(odd.pages).toHaveLength(26);
    const long = planInterior(story(Array<LayoutId>(24).fill("spread")), spec);
    expect(long.fits).toBe(false);
  });
});

describe("spine text (SS-91)", () => {
  it("goes on the spine only from the interim minimum width", async () => {
    const { SPINE_TEXT_MIN_IN, spineTextFits } = await import("../src");
    expect(spineTextFits(SPINE_TEXT_MIN_IN)).toBe(true);
    expect(spineTextFits(SPINE_TEXT_MIN_IN - 0.001)).toBe(false);
    // With the interim specs: a 24-page hardcover carries it, a 24-page softcover doesn't.
    expect(spineTextFits(spineWidthIn(printSpecs.hardcover_8_5x8_5, 24))).toBe(true);
    expect(spineTextFits(spineWidthIn(printSpecs.softcover_8x8, 24))).toBe(false);
  });
});
