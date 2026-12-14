import { BLEED_IN, isInSafeArea, layoutIds, pageGeometry, trimIds, trimSizes } from "@storybook-studio/book-layout";
import { describe, expect, it } from "vitest";
import { boxInView, pageFrame } from "./pageFrame";

// SS-94: what one printed page shows, from the same geometry as print.

describe("pageFrame", () => {
  it("shows exactly the trim of a single page outside preflight mode", () => {
    for (const trim of trimIds) {
      for (const layout of layoutIds.filter((l) => l !== "spread")) {
        const frame = pageFrame({ trim, layout, part: "whole", side: "right", preflight: false });
        expect(frame.view).toEqual(pageGeometry(trim, layout).trimBox);
        expect(isInSafeArea(frame.geometry, frame.safe)).toBe(true);
      }
    }
  });

  it("splits a spread at the gutter, each half with its own safe area", () => {
    const { widthIn, heightIn } = trimSizes.softcover_8x8;
    const left = pageFrame({ trim: "softcover_8x8", layout: "spread", part: "left", side: "left", preflight: false });
    const right = pageFrame({ trim: "softcover_8x8", layout: "spread", part: "right", side: "right", preflight: false });
    expect(left.trim).toEqual({ x: BLEED_IN, y: BLEED_IN, width: widthIn, height: heightIn });
    expect(right.trim).toEqual({ x: BLEED_IN + widthIn, y: BLEED_IN, width: widthIn, height: heightIn });
    expect(left.geometry.gutterX).toBe(right.trim.x);
    expect(right.safe).toEqual(right.geometry.safeBoxes[1]);
  });

  it("adds the bleed on the outside edges only in preflight mode", () => {
    const left = pageFrame({ trim: "hardcover_8_5x8_5", layout: "text_only", part: "whole", side: "left", preflight: true });
    expect(left.view).toEqual({ x: 0, y: 0, width: 8.5 + BLEED_IN, height: 8.5 + 2 * BLEED_IN });
    const right = pageFrame({ trim: "hardcover_8_5x8_5", layout: "text_only", part: "whole", side: "right", preflight: true });
    expect(right.view).toEqual({ x: BLEED_IN, y: 0, width: 8.5 + BLEED_IN, height: 8.5 + 2 * BLEED_IN });
  });

  it("converts boxes to pixels relative to the view", () => {
    expect(boxInView({ x: 1, y: 2, width: 3, height: 4 }, { x: 0.5, y: 0.5, width: 10, height: 10 }, 10)).toEqual({ left: 5, top: 15, width: 30, height: 40 });
  });
});
