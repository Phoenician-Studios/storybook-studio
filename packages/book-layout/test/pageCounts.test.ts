import { describe, expect, it } from "vitest";
import { isStoryPageCount, KEEPSAKE_PAGE_COUNT, PRINTED_PAGES, printedPages, storyPageCounts } from "../src";

describe("page counts", () => {
  it("every outline length fits the print formats, padded to the minimum with blank pages", () => {
    for (const story of storyPageCounts) {
      const pages = printedPages(story);
      expect(pages.fits).toBe(true);
      expect(pages.total).toBeGreaterThanOrEqual(PRINTED_PAGES.min);
      expect(pages.total).toBeLessThanOrEqual(PRINTED_PAGES.max);
      expect(pages.story + pages.keepsake + pages.blank).toBe(pages.total);
    }
    expect(printedPages(12)).toEqual({ story: 12, keepsake: KEEPSAKE_PAGE_COUNT, blank: 10, total: 24, fits: true });
    expect(printedPages(24)).toEqual({ story: 24, keepsake: KEEPSAKE_PAGE_COUNT, blank: 0, total: 26, fits: true });
  });

  it("says when a book is over the maximum", () => {
    expect(printedPages(30).fits).toBe(true);
    expect(printedPages(31).fits).toBe(false);
    expect(() => printedPages(-1)).toThrow();
    expect(() => printedPages(1.5)).toThrow();
  });

  it("knows the outline lengths, matching the database's", async () => {
    expect([12, 16, 24].every(isStoryPageCount)).toBe(true);
    expect(isStoryPageCount(20)).toBe(false);
    const { storyPageCounts: dbCounts } = await import("../../db/src/schema/enums");
    expect([...storyPageCounts]).toEqual([...dbCounts]);
  });
});
