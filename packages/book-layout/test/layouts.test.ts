import { describe, expect, it } from "vitest";
import {
  BLEED_IN,
  SAFE_INSET_IN,
  box,
  boxToPixels,
  contains,
  exportPixelSize,
  inchesToPixels,
  isInSafeArea,
  isLayoutId,
  isTrimId,
  layoutHasPicture,
  layoutHasText,
  layoutIds,
  pageGeometry,
  trimIds,
  trimSizes,
} from "../src";

const combos = trimIds.flatMap((trim) => layoutIds.map((layout) => [trim, layout] as const));

describe("every trim and layout", () => {
  it.each(combos)("%s %s: text box sits inside one page's safe area", (trim, layout) => {
    const g = pageGeometry(trim, layout);
    if (g.text) expect(isInSafeArea(g, g.text)).toBe(true);
  });

  it.each(combos)("%s %s: boxes nest bleed > trim > safe", (trim, layout) => {
    const g = pageGeometry(trim, layout);
    expect(contains(g.bleedBox, g.trimBox)).toBe(true);
    for (const safe of g.safeBoxes) expect(contains(g.trimBox, safe)).toBe(true);
    if (g.picture) expect(contains(g.bleedBox, g.picture)).toBe(true);
  });

  it.each(combos)("%s %s: bleed is 0.125 in on every edge", (trim, layout) => {
    const g = pageGeometry(trim, layout);
    expect(g.trimBox.x).toBe(BLEED_IN);
    expect(g.trimBox.y).toBe(BLEED_IN);
    expect(g.bleedBox.width - g.trimBox.width).toBeCloseTo(2 * BLEED_IN);
    expect(g.bleedBox.height - g.trimBox.height).toBeCloseTo(2 * BLEED_IN);
  });
});

describe("layoutHasPicture (SS-131)", () => {
  it.each(combos)("%s %s: says whether the page prints a picture, as its geometry does", (trim, layout) => {
    expect(layoutHasPicture(layout)).toBe(pageGeometry(trim, layout).picture !== undefined);
  });
});

describe("layoutHasText (SS-103)", () => {
  it.each(combos)("%s %s: says whether the page prints words, as its geometry does", (trim, layout) => {
    expect(layoutHasText(layout)).toBe(pageGeometry(trim, layout).text !== undefined);
  });
});

describe("layouts", () => {
  it("full_bleed is a picture to the bleed edge, with no text", () => {
    const g = pageGeometry("softcover_8x8", "full_bleed");
    expect(g.picture).toEqual(g.bleedBox);
    expect(g.text).toBeUndefined();
  });

  it("text_only has text in the safe area and no picture", () => {
    const g = pageGeometry("hardcover_8_5x8_5", "text_only");
    expect(g.picture).toBeUndefined();
    expect(g.text).toEqual(g.safeBoxes[0]);
  });

  it("picture_top puts the picture above the text, without overlap", () => {
    const g = pageGeometry("hardcover_8_5x8_5", "picture_top");
    if (!g.picture || !g.text) throw new Error("picture_top needs both boxes");
    expect(g.picture.y).toBe(0);
    expect(g.picture.width).toBe(g.bleedBox.width);
    expect(g.text.y).toBeGreaterThan(g.picture.y + g.picture.height);
    expect(g.text.height).toBeGreaterThan(1);
  });
});

describe("two-page spread", () => {
  it.each(trimIds)("%s spans two trims and the gutter sits between them", (trim) => {
    const { widthIn, heightIn } = trimSizes[trim];
    const g = pageGeometry(trim, "spread");
    expect(g.pageCount).toBe(2);
    expect(g.trimBox.width).toBe(2 * widthIn);
    expect(g.trimBox.height).toBe(heightIn);
    expect(g.gutterX).toBe(BLEED_IN + widthIn);
    expect(g.picture).toEqual(g.bleedBox);
  });

  it("has one safe area per page, each clear of the gutter", () => {
    const g = pageGeometry("softcover_8x8", "spread");
    const gutter = g.gutterX ?? Number.NaN;
    const [left, right] = g.safeBoxes;
    if (!left || !right) throw new Error("a spread needs two safe areas");
    expect(gutter - (left.x + left.width)).toBeCloseTo(SAFE_INSET_IN);
    expect(right.x - gutter).toBeCloseTo(SAFE_INSET_IN);
  });

  it("rejects a box that crosses the gutter, even inside the trim", () => {
    const g = pageGeometry("softcover_8x8", "spread");
    const gutter = g.gutterX ?? Number.NaN;
    expect(isInSafeArea(g, box(gutter - 1, 2, 2, 1))).toBe(false);
    expect(isInSafeArea(g, box(gutter + 1, 2, 2, 1))).toBe(true);
  });

  it("single pages have no gutter", () => {
    expect(pageGeometry("softcover_8x8", "picture_top").gutterX).toBeUndefined();
  });
});

describe("safe area checks", () => {
  const g = pageGeometry("softcover_8x8", "text_only");

  it("accepts a box on the safe edge and rejects one past it", () => {
    const safe = g.safeBoxes[0];
    if (!safe) throw new Error("missing safe area");
    expect(isInSafeArea(g, safe)).toBe(true);
    expect(isInSafeArea(g, box(safe.x - 0.01, safe.y, 1, 1))).toBe(false);
    expect(isInSafeArea(g, box(safe.x, safe.y, safe.width + 0.01, 1))).toBe(false);
  });
});

describe("units", () => {
  it("converts inches to pixels at 300 DPI by default", () => {
    expect(inchesToPixels(1)).toBe(300);
    expect(inchesToPixels(BLEED_IN)).toBe(38);
    expect(inchesToPixels(8.75)).toBe(2625);
    expect(inchesToPixels(2, 150)).toBe(300);
  });

  it("rejects negative or non-finite input", () => {
    expect(() => inchesToPixels(-1)).toThrow(RangeError);
    expect(() => inchesToPixels(Number.NaN)).toThrow(RangeError);
    expect(() => inchesToPixels(1, 0)).toThrow(RangeError);
  });

  it("keeps adjacent boxes adjacent after rounding", () => {
    const a = boxToPixels(box(0, 0, 1.0017, 1));
    const b = boxToPixels(box(1.0017, 0, 1, 1));
    expect(a.x + a.width).toBe(b.x);
  });

  it.each([
    ["softcover_8x8", "picture_top", 2475, 2475],
    ["hardcover_8_5x8_5", "full_bleed", 2625, 2625],
    ["softcover_8x8", "spread", 4875, 2475],
    ["hardcover_8_5x8_5", "spread", 5175, 2625],
  ] as const)("exports %s %s at %i × %i px", (trim, layout, width, height) => {
    expect(exportPixelSize(trim, layout)).toEqual({ width, height });
  });
});

describe("guards", () => {
  it("recognizes only known ids", () => {
    expect(isTrimId("softcover_8x8")).toBe(true);
    expect(isTrimId("a4")).toBe(false);
    expect(isLayoutId("spread")).toBe(true);
    expect(isLayoutId(42)).toBe(false);
  });
});
