import { describe, expect, it } from "vitest";
import {
  contains,
  exportPixelSize,
  originalArtCaption,
  originalArtPageLayout,
  planInterior,
  preflightBook,
  preflightMessage,
  printSpecs,
  splitOriginalArt,
  type Box,
  type LayoutId,
  type PreflightStoryPage,
} from "../src";

// The "Original art" spread (SS-131): which drawings go on which page, the
// grid on each page, where the spread goes in the printed book, and the print
// checks on its drawings. Small, representative counts only.

const specs = [printSpecs.softcover_8x8, printSpecs.hardcover_8_5x8_5];
const counts = [1, 2, 3, 7, 12];
const story = (n: number, layout: LayoutId = "picture_top") => Array.from({ length: n }, () => ({ layout }));

function safeArea(spec: (typeof specs)[number]): Box {
  return { x: spec.bleedIn + spec.safeInsetIn, y: spec.bleedIn + spec.safeInsetIn, width: spec.trimWidthIn - 2 * spec.safeInsetIn, height: spec.trimHeightIn - 2 * spec.safeInsetIn };
}

const overlaps = (a: Box, b: Box) => a.x < b.x + b.width - 1e-9 && b.x < a.x + a.width - 1e-9 && a.y < b.y + b.height - 1e-9 && b.y < a.y + a.height - 1e-9;

describe("splitOriginalArt", () => {
  it("puts the smaller half on the left page with the heading, so a single drawing faces it", () => {
    expect(splitOriginalArt(1)).toEqual({ left: [], right: [0] });
    expect(splitOriginalArt(2)).toEqual({ left: [0], right: [1] });
    expect(splitOriginalArt(5)).toEqual({ left: [0, 1], right: [2, 3, 4] });
    expect(splitOriginalArt(0)).toEqual({ left: [], right: [] });
  });

  it("refuses a count that isn't a whole number", () => {
    for (const bad of [-1, 1.5, Number.NaN]) expect(() => splitOriginalArt(bad)).toThrow();
  });
});

describe("originalArtPageLayout", () => {
  it("keeps every drawing, caption and the heading inside the page's safe area, without overlapping", () => {
    for (const spec of specs) {
      const safe = safeArea(spec);
      for (const side of ["left", "right"] as const) {
        for (const count of counts) {
          const layout = originalArtPageLayout(spec, side, count);
          const boxes = [...(layout.heading ? [layout.heading] : []), ...layout.cells.flatMap((c) => [c.picture, c.caption])];
          expect(layout.cells).toHaveLength(count);
          for (const b of boxes) expect(contains(safe, b), `${spec.product} ${side} ${count}`).toBe(true);
          for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) expect(overlaps(a, b), `${spec.product} ${side} ${count}`).toBe(false);
        }
      }
    }
  });

  it("puts the heading on the left page only, and still lays out a left page with no drawings", () => {
    const spec = specs[0]!;
    expect(originalArtPageLayout(spec, "left", 0)).toMatchObject({ heading: expect.any(Object), cells: [] });
    expect(originalArtPageLayout(spec, "right", 2).heading).toBeNull();
  });

  it("captions each drawing with its page", () => {
    expect(originalArtCaption(4)).toBe("Page 4");
  });
});

describe("the original art spread in the printed book", () => {
  const spec = printSpecs.softcover_8x8;

  it("comes after the story and before the keepsake pages, on facing pages", () => {
    // 12 single pages end on a left-hand page, so an alignment blank goes first.
    const plan = planInterior(story(12), spec, { originalArt: 3 });
    expect(plan.pages[12]).toEqual({ kind: "blank", reason: "alignment" });
    expect(plan.pages[13]).toEqual({ kind: "original_art", side: "left", items: [0] });
    expect(plan.pages[14]).toEqual({ kind: "original_art", side: "right", items: [1, 2] });
    expect(plan.pages[15]).toEqual({ kind: "keepsake", keepsake: "about_the_author" });
    expect(plan).toMatchObject({ storyPrintedPages: 12, originalArtPrintedPages: 3, fits: true });
    // A left half sits at an odd 0-based index (page 1 is a right-hand page).
    expect(planInterior(story(11), spec, { originalArt: 2 }).pages.slice(11, 13)).toEqual([
      { kind: "original_art", side: "left", items: [0] },
      { kind: "original_art", side: "right", items: [1] },
    ]);
  });

  it("adds nothing without drawings, and keeps the even page count and the minimum", () => {
    expect(planInterior(story(12), spec, { originalArt: 0 })).toEqual(planInterior(story(12), spec));
    const plan = planInterior(story(16), spec, { originalArt: 4 });
    expect(plan.pages.length % spec.pages.multipleOf).toBe(0);
    expect(plan.pages.length).toBeGreaterThanOrEqual(spec.pages.min);
  });

  it("counts toward the page limit: a book that fits without it may not fit with it", () => {
    const full = story(28);
    expect(planInterior(full, spec).fits).toBe(true);
    expect(planInterior(full, spec, { originalArt: 2 }).fits).toBe(false);
  });
});

describe("preflight with the original art spread", () => {
  const spec = printSpecs.hardcover_8_5x8_5;
  const whole = exportPixelSize(spec.product, "picture_top");
  const page = (): PreflightStoryPage => ({ layout: "picture_top", text: "Synthetic words.", picture: { size: { widthPx: whole.width, heightPx: whole.height }, placement: "fit" } });
  const pages = Array.from({ length: 12 }, page);

  it("passes the child's whole-page drawings, which print far above 300 DPI at their size in the grid", () => {
    const result = preflightBook({ pages, originalArt: [{ page: 2, size: { widthPx: whole.width, heightPx: whole.height } }, { page: 5, size: { widthPx: whole.width, heightPx: whole.height } }] }, spec);
    expect(result.issues).toEqual([]);
    expect(result.printedPages).toBe(planInterior(pages, spec, { originalArt: 2 }).pages.length);
  });

  it("flags a drawing too small for its place in the spread, naming its page as original art", () => {
    const result = preflightBook({ pages, originalArt: [{ page: 3, size: { widthPx: 200, heightPx: 200 } }, { page: 7, size: null }] }, spec);
    expect(result.issues).toEqual([
      expect.objectContaining({ code: "very_low_resolution", page: 3, part: "original_art", severity: "blocking" }),
      expect.objectContaining({ code: "unknown_resolution", page: 7, part: "original_art", severity: "warning" }),
    ]);
    expect(preflightMessage(result.issues[0]!, "parent", spec)).toMatch(/^Original art, page 3: /);
    expect(preflightMessage(result.issues[0]!, "kid", spec)).toMatch(/^Your first drawing for page 3: /);
  });

  it("blocks a book the spread takes over the page limit", () => {
    const many = Array.from({ length: 28 }, page);
    expect(preflightBook({ pages: many }, printSpecs.softcover_8x8).issues).toEqual([]);
    expect(preflightBook({ pages: many, originalArt: [{ page: 1, size: { widthPx: whole.width, heightPx: whole.height } }] }, printSpecs.softcover_8x8).issues).toEqual([
      expect.objectContaining({ code: "too_many_pages", severity: "blocking" }),
    ]);
  });
});
