import { describe, expect, it } from "vitest";
import { backCoverText, bookCreditLine, contains, COVER_TYPE, coverBylineBox, coverGeometry, coverTitleBox, printSpecs } from "../src";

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

describe("coverBylineBox (SS-92)", () => {
  it("sits straight under the title box, inside the front safe area, on every print size", () => {
    for (const spec of Object.values(printSpecs)) {
      const g = coverGeometry(spec, 24);
      const t = coverTitleBox(g);
      const b = coverBylineBox(g);
      expect(contains(g.frontSafeBox, b)).toBe(true);
      expect(b.y).toBeCloseTo(t.y + t.height);
      expect(b.x).toBe(t.x);
      expect(b.width).toBe(t.width);
      expect(b.y + b.height).toBeCloseTo(g.frontSafeBox.y + g.frontSafeBox.height);
    }
  });

  it("has room for a long generated credit: many 30-character nicknames, writers and illustrators apart, with the AI helpers", () => {
    const kids = Array.from({ length: 6 }, (_, i) => ({ kind: "child" as const, nickname: `Synthetic Nickname Number ${String(i).padStart(4, "0")}`, ageBand: "5-8" as const }));
    const grownUp = { kind: "grown_up" as const, displayName: "A grown-up" };
    const line = bookCreditLine({ writers: kids.slice(0, 3), illustrators: [...kids.slice(3), grownUp], polishedWithAiHelpers: true, wordsDraftedByAi: true, aiMadePictures: false });
    for (const spec of Object.values(printSpecs)) {
      const b = coverBylineBox(coverGeometry(spec, 24));
      // A generous estimate: each character at most 0.6 em wide, plus a line for word wrapping.
      const perLine = Math.floor(b.width / (COVER_TYPE.byline.fontSizeIn * 0.6));
      const lines = Math.ceil(line.length / perLine) + 1;
      expect(lines * COVER_TYPE.byline.fontSizeIn * COVER_TYPE.byline.lineHeight).toBeLessThan(b.height);
    }
  });
});
