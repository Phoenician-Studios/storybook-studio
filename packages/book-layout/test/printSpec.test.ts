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

  it("pads to an even page count and says when a book is too long", () => {
    const odd = planInterior(story(Array<LayoutId>(23).fill("text_only")), spec);
    expect(odd.pages.length % 2).toBe(0);
    expect(odd.pages).toHaveLength(26);
    const long = planInterior(story(Array<LayoutId>(24).fill("spread")), spec);
    expect(long.fits).toBe(false);
  });
});
