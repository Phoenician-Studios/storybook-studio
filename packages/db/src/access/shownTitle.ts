import { sql } from "drizzle-orm";

/**
 * The name a screen shows for a book (SS-219): the cover's title, where the
 * app saves what the family types, else the book's own name, else "". Select
 * it in any query that reads the `book` table under its own name.
 *
 * Column names are written out because Drizzle drops the table name from a
 * column in a single-table select, and `id` would then mean the cover's.
 *
 * For display only. The text checks (storyText.ts, releaseGate.ts,
 * staffReview.ts), the cover designer and print read each title on
 * its own; print then follows the same rule (printRender.ts, SS-221).
 */
export const shownTitle = sql<string>`coalesce((SELECT shown_cover.title FROM cover shown_cover WHERE shown_cover.book_id = book.id AND trim(shown_cover.title) <> ''), book.title)`;
