import { describe, expect, it } from "vitest";
import { backCoverText, contains, coverGeometry, coverTitleBox, printSpecs } from "../src";

describe("backCoverText (SS-91)", () => {
  it("puts the blurb, then the dedication, on the back cover, skipping an empty one", () => {
    expect(backCoverText("A made-up blurb.", "For Testgran")).toBe("A made-up blurb.\n\nFor Testgran");
    expect(backCoverText("", "For Testgran")).toBe("For Testgran");
    expect(backCoverText("A made-up blurb.", "")).toBe("A made-up blurb.");
    expect(backCoverText("", "")).toBe("");
  });
});

describe("coverTitleBox (SS-91)", () => {
  it("is the top half of the front safe area", () => {
    const g = coverGeometry(printSpecs.hardcover_8_5x8_5, 24);
    const t = coverTitleBox(g);
    expect(contains(g.frontSafeBox, t)).toBe(true);
    expect(t.y).toBe(g.frontSafeBox.y);
    expect(t.height).toBeCloseTo(g.frontSafeBox.height / 2);
  });
});
