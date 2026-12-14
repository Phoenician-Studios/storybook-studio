/**
 * How many pages a book has, and whether that fits the print formats
 * (product plan §5: softcover and hardcover, 24 to 32 printed pages). The
 * planner's outline (SS-70) and preflight (SS-95) both use these numbers.
 */

/** Story pages the outline can have. Matches `storyPageCounts` in packages/db/src/schema/enums.ts. */
export const storyPageCounts = [12, 16, 24] as const;
export type StoryPageCount = (typeof storyPageCounts)[number];

export function isStoryPageCount(value: number): value is StoryPageCount {
  return (storyPageCounts as readonly number[]).includes(value);
}

/** Printed pages a book may have, keepsake pages included (product plan §5). */
export const PRINTED_PAGES = { min: 24, max: 32 } as const;

/** Pages added to every book after the story (keepsakes.ts): About the Author and the copyright page. */
export const KEEPSAKE_PAGE_COUNT = 2;

export interface PrintedPages {
  readonly story: number;
  readonly keepsake: number;
  /** Blank pages needed to reach the format's minimum. */
  readonly blank: number;
  readonly total: number;
  /** False when the story and keepsake pages are already over the maximum. */
  readonly fits: boolean;
}

/** The printed pages for a number of story pages. */
export function printedPages(story: number): PrintedPages {
  if (!Number.isInteger(story) || story < 0) throw new Error("Story pages must be a whole number");
  const used = story + KEEPSAKE_PAGE_COUNT;
  const blank = Math.max(0, PRINTED_PAGES.min - used);
  return { story, keepsake: KEEPSAKE_PAGE_COUNT, blank, total: used + blank, fits: used <= PRINTED_PAGES.max };
}
