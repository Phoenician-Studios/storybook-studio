import { describe, expect, it } from "vitest";
import { blocksEdit, fitsHeight } from "./overflow";
import { isSpellRequest, isSpellResponse } from "./spell-protocol";
import { loadTestSpeller } from "./test-speller";
import { findMisspellings, swapFirstWord, wordsIn } from "./spelling";

describe("wordsIn", () => {
  it("finds words with their positions, keeping inner apostrophes", () => {
    expect(wordsIn("Pip's cave, 3 owls!")).toEqual([
      { from: 0, to: 5, word: "Pip's" },
      { from: 6, to: 10, word: "cave" },
      { from: 14, to: 18, word: "owls" },
    ]);
  });

  it("skips numbers and punctuation", () => {
    expect(wordsIn("123 -- ?!")).toEqual([]);
  });
});

describe("findMisspellings", () => {
  it("reports flagged words and leaves the text alone", () => {
    const text = "The nite was dark";
    const found = findMisspellings(text, (w) => w === "nite");
    expect(found).toEqual([{ from: 4, to: 8, word: "nite" }]);
    expect(text).toBe("The nite was dark");
  });
});

describe("dictionary speller", () => {
  const speller = loadTestSpeller();

  it("flags misspelled words only", async () => {
    expect(await speller.misspelled(["The", "freind", "was", "so", "kind", "don't", "don’t"])).toEqual(["freind"]);
  });

  it("suggests a spelling, best first, at most three", async () => {
    expect(await speller.suggest("freind")).toEqual(["friend"]);
    const suggestions = await speller.suggest("litle");
    expect(suggestions[0]).toBe("little");
    expect(suggestions.length).toBeLessThanOrEqual(3);
  });
});

describe("overflow", () => {
  it("refuses an edit that makes overflowing text taller", () => {
    expect(blocksEdit({ boxHeight: 100, previousHeight: 100, height: 140 })).toBe(true);
  });

  it("refuses a same-length replacement that wraps onto a new line", () => {
    expect(blocksEdit({ boxHeight: 100, previousHeight: 100, height: 140 })).toBe(true);
  });

  it("allows edits that leave overflowing text no taller, so the child can fix it", () => {
    expect(blocksEdit({ boxHeight: 100, previousHeight: 180, height: 140 })).toBe(false);
    expect(blocksEdit({ boxHeight: 100, previousHeight: 140, height: 140 })).toBe(false);
  });

  it("allows anything that fits", () => {
    expect(blocksEdit({ boxHeight: 100, previousHeight: 40, height: 100 })).toBe(false);
  });

  it("measures with a pixel of slack", () => {
    expect(fitsHeight(101, 100)).toBe(true);
    expect(fitsHeight(102, 100)).toBe(false);
  });
});

describe("worker messages", () => {
  it("accepts well-formed requests and responses only", () => {
    expect(isSpellRequest({ id: 1, kind: "misspelled", words: ["a"] })).toBe(true);
    expect(isSpellRequest({ id: 1, kind: "suggest", word: "a" })).toBe(true);
    expect(isSpellRequest({ id: 1, kind: "misspelled", words: [1] })).toBe(false);
    expect(isSpellRequest({ kind: "suggest", word: "a" })).toBe(false);
    expect(isSpellResponse({ id: 1, ok: true, words: ["a"] })).toBe(true);
    expect(isSpellResponse({ id: 1, ok: false })).toBe(true);
    expect(isSpellResponse({ id: "1", ok: true, words: [] })).toBe(false);
  });
});

describe("swapFirstWord (SS-78)", () => {
  it("swaps the first whole word only, and leaves everything else exactly as written", () => {
    expect(swapFirstWord("The nite was dark. A dark nite!", "nite", "night")).toBe("The night was dark. A dark nite!");
    expect(swapFirstWord("  Big bigger big\nbig", "big", "huge")).toBe("  Big bigger huge\nbig");
    expect(swapFirstWord("Pip's cave", "Pip's", "Pips")).toBe("Pips cave");
    // The word helper's one capital (SS-209).
    expect(swapFirstWord("I saw him and i ran", "i", "I")).toBe("I saw him and I ran");
  });

  it("never matches inside a longer word, and says so when the word isn't there", () => {
    expect(swapFirstWord("The bigger biggest", "big", "huge")).toBeNull();
    expect(swapFirstWord("Pip's cave", "Pip", "Pop")).toBeNull();
    expect(swapFirstWord("", "big", "huge")).toBeNull();
  });
});
