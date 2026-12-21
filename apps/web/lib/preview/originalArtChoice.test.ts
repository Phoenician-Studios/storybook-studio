import { describe, expect, it } from "vitest";
import { originalArtChoice, originalArtPagesText } from "./originalArtChoice";

// SS-131: which way a screen shows the "Original art" spread, and how it names the pages.

describe("originalArtChoice", () => {
  it("follows ?art=1 and ?art=0, and the stored choice otherwise", () => {
    expect(originalArtChoice("1", false)).toBe(true);
    expect(originalArtChoice("0", true)).toBe(false);
    expect(originalArtChoice(undefined, true)).toBe(true);
    expect(originalArtChoice(undefined, false)).toBe(false);
  });

  it("ignores anything else, a repeated parameter included", () => {
    expect(originalArtChoice("yes", false)).toBe(false);
    expect(originalArtChoice(["1", "1"], false)).toBe(false);
    expect(originalArtChoice(["0"], true)).toBe(true);
  });
});

describe("originalArtPagesText", () => {
  it("names one page, two pages, or a list", () => {
    expect(originalArtPagesText([4])).toBe("Page 4");
    expect(originalArtPagesText([2, 5])).toBe("Pages 2 and 5");
    expect(originalArtPagesText([2, 5, 7])).toBe("Pages 2, 5 and 7");
  });
});
