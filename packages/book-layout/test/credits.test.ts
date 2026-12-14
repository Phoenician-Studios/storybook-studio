import { describe, expect, it } from "vitest";
import { aiHelpersCredit, bookCreditLine, pageCreditLine, type Author } from "../src";

// Honest credits (SS-86): generated from page credits and the AI-use log.
// Synthetic names only.

const mia: Author = { kind: "child", nickname: "Mia", ageBand: "5-8" };
const leo: Author = { kind: "child", nickname: "Leo", ageBand: "9-12" };
const dad: Author = { kind: "grown_up", displayName: "Dad" };

describe("bookCreditLine", () => {
  it("adds 'polished with AI helpers' exactly when the AI log says so", () => {
    expect(bookCreditLine({ writers: [mia], illustrators: [mia], polishedWithAiHelpers: false })).toBe("Story and art by Mia");
    expect(bookCreditLine({ writers: [mia], illustrators: [mia], polishedWithAiHelpers: true })).toBe(`Story and art by Mia · ${aiHelpersCredit}`);
  });

  it("names writers and illustrators separately when they differ, without duplicates", () => {
    expect(bookCreditLine({ writers: [mia, mia], illustrators: [mia, dad], polishedWithAiHelpers: true })).toBe(
      "Story by Mia · Pictures by Mia and Dad · polished with AI helpers",
    );
    expect(bookCreditLine({ writers: [mia, leo, dad], illustrators: [], polishedWithAiHelpers: false })).toBe("Story by Mia, Leo and Dad");
  });

  it("refuses a book with no one credited", () => {
    expect(() => bookCreditLine({ writers: [], illustrators: [], polishedWithAiHelpers: true })).toThrow();
  });

  it("shows only nicknames and grown-up display names, never an age band", () => {
    expect(bookCreditLine({ writers: [leo], illustrators: [leo], polishedWithAiHelpers: false })).not.toMatch(/9|12|age/);
  });
});

describe("pageCreditLine", () => {
  it("matches the preview: words and pictures, with the AI part when the page's log has a helper", () => {
    expect(pageCreditLine({ writers: [mia], illustrators: [mia], polishedWithAiHelpers: true })).toBe("Words by Mia · Pictures by Mia, polished with AI helpers");
    expect(pageCreditLine({ writers: [mia], illustrators: [], polishedWithAiHelpers: false })).toBe("Words by Mia");
  });

  it("never hides AI use on a page nobody is credited on yet", () => {
    expect(pageCreditLine({ writers: [], illustrators: [], polishedWithAiHelpers: true })).toBe("Made with AI helpers");
    expect(pageCreditLine({ writers: [], illustrators: [], polishedWithAiHelpers: false })).toBe("");
  });
});
