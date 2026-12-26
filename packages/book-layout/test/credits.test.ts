import { describe, expect, it } from "vitest";
import { aiDraftedCredit, aiHelpersCredit, bookCreditLine, pageCreditLine, type Author } from "../src";

// Honest credits (SS-86): generated from page credits and the AI-use log.
// Synthetic names only.

const mia: Author = { kind: "child", nickname: "Mia", ageBand: "5-8" };
const leo: Author = { kind: "child", nickname: "Leo", ageBand: "9-12" };
const dad: Author = { kind: "grown_up", displayName: "Dad" };

describe("bookCreditLine", () => {
  it("adds 'polished with AI helpers' exactly when the AI log says so", () => {
    expect(bookCreditLine({ writers: [mia], illustrators: [mia], polishedWithAiHelpers: false, wordsDraftedByAi: false, aiMadePictures: false })).toBe("Story and art by Mia");
    expect(bookCreditLine({ writers: [mia], illustrators: [mia], polishedWithAiHelpers: true, wordsDraftedByAi: false, aiMadePictures: false })).toBe(`Story and art by Mia · ${aiHelpersCredit}`);
  });

  it("says 'some words drafted by AI' when the author kept a draft, after any other help (SS-240)", () => {
    const by = { writers: [mia], illustrators: [mia] };
    expect(aiDraftedCredit).toBe("some words drafted by AI");
    expect(bookCreditLine({ ...by, polishedWithAiHelpers: false, wordsDraftedByAi: true, aiMadePictures: false })).toBe("Story and art by Mia · some words drafted by AI");
    expect(bookCreditLine({ ...by, polishedWithAiHelpers: true, wordsDraftedByAi: true, aiMadePictures: false })).toBe("Story and art by Mia · polished with AI helpers · some words drafted by AI");
    expect(pageCreditLine({ ...by, polishedWithAiHelpers: false, wordsDraftedByAi: true, aiMadePictures: false })).toBe("Words by Mia · Pictures by Mia, some words drafted by AI");
    expect(pageCreditLine({ writers: [], illustrators: [], polishedWithAiHelpers: false, wordsDraftedByAi: true, aiMadePictures: false })).toBe("Made with AI helpers");
  });

  it("names writers and illustrators separately when they differ, without duplicates", () => {
    expect(bookCreditLine({ writers: [mia, mia], illustrators: [mia, dad], polishedWithAiHelpers: true, wordsDraftedByAi: false, aiMadePictures: false })).toBe(
      "Story by Mia · Pictures by Mia and Dad · polished with AI helpers",
    );
    expect(bookCreditLine({ writers: [mia, leo, dad], illustrators: [], polishedWithAiHelpers: false, wordsDraftedByAi: false, aiMadePictures: false })).toBe("Story by Mia, Leo and Dad");
  });

  it("refuses a book with no one credited", () => {
    expect(() => bookCreditLine({ writers: [], illustrators: [], polishedWithAiHelpers: true, wordsDraftedByAi: false, aiMadePictures: false })).toThrow();
  });

  it("shows only nicknames and grown-up display names, never an age band", () => {
    expect(bookCreditLine({ writers: [leo], illustrators: [leo], polishedWithAiHelpers: false, wordsDraftedByAi: false, aiMadePictures: false })).not.toMatch(/9|12|age/);
  });
});

describe("pictures AI made (SS-237)", () => {
  const credit = (illustrators: Parameters<typeof bookCreditLine>[0]["illustrators"], polishedWithAiHelpers = false) => bookCreditLine({ writers: [mia], illustrators, polishedWithAiHelpers, wordsDraftedByAi: false, aiMadePictures: true });

  it("credits them to an AI helper, never to the person who wrote the page", () => {
    expect(credit([])).toBe("Story by Mia · Pictures by an AI helper");
  });

  it("names the people who drew the other pages first, and never says one person made all of it", () => {
    expect(credit([mia])).toBe("Story by Mia · Pictures by Mia and an AI helper");
    expect(credit([mia, leo])).toBe("Story by Mia · Pictures by Mia, Leo and an AI helper");
  });

  it("keeps the other helpers' credit next to it", () => {
    expect(credit([], true)).toBe("Story by Mia · Pictures by an AI helper · polished with AI helpers");
  });

  it("never hides them in a book nobody is credited on", () => {
    expect(bookCreditLine({ writers: [], illustrators: [], polishedWithAiHelpers: false, wordsDraftedByAi: false, aiMadePictures: true })).toBe("Pictures by an AI helper");
    expect(pageCreditLine({ writers: [mia], illustrators: [], polishedWithAiHelpers: false, wordsDraftedByAi: false, aiMadePictures: true })).toBe("Words by Mia · Pictures by an AI helper");
  });
});

describe("pageCreditLine", () => {
  it("matches the preview: words and pictures, with the AI part when the page's log has a helper", () => {
    expect(pageCreditLine({ writers: [mia], illustrators: [mia], polishedWithAiHelpers: true, wordsDraftedByAi: false, aiMadePictures: false })).toBe("Words by Mia · Pictures by Mia, polished with AI helpers");
    expect(pageCreditLine({ writers: [mia], illustrators: [], polishedWithAiHelpers: false, wordsDraftedByAi: false, aiMadePictures: false })).toBe("Words by Mia");
  });

  it("never hides AI use on a page nobody is credited on yet", () => {
    expect(pageCreditLine({ writers: [], illustrators: [], polishedWithAiHelpers: true, wordsDraftedByAi: false, aiMadePictures: false })).toBe("Made with AI helpers");
    expect(pageCreditLine({ writers: [], illustrators: [], polishedWithAiHelpers: false, wordsDraftedByAi: false, aiMadePictures: false })).toBe("");
  });
});
