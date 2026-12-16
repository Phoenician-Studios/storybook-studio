import { sql } from "drizzle-orm";
import { check, index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { id, oneOf, timestamp } from "./columns";
import { suggestionKinds, suggestionStickers } from "./enums";
import { family, parentUser } from "./family";
import { book, page } from "./book";

/**
 * A grown-up's suggestion on a page (SS-90, product plan §4 "Suggestions, not
 * overwrites"): new words for the page, or a note with an optional sticker.
 * The child whose page it is (or the family's parent) takes or dismisses
 * each one, and the row is deleted either way; taking words saves them as
 * the child's own edit, so the page's credit stays the child's. While the
 * family is on legal hold (SS-167) the row is kept, marked `decided_at` and
 * no longer shown; the nightly `suggestions` rule deletes it once the hold
 * ends.
 *
 * - `text` passed the story-text filter (SS-106) before it was stored; a
 *   flagged suggestion is never stored, so the child never sees it.
 * - The author is a grown-up account (the family's parent or an invited
 *   co-author). Deleting that account, the page, the book or the family
 *   deletes the suggestion.
 *
 * Retention (packages/policy retention.ts, `suggestions`): until it's taken
 * or dismissed, and never longer than its page.
 */
export const suggestion = sqliteTable(
  "suggestion",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    pageId: text("page_id")
      .notNull()
      .references(() => page.id, { onDelete: "cascade" }),
    authorParentUserId: text("author_parent_user_id")
      .notNull()
      .references(() => parentUser.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: suggestionKinds }).notNull(),
    sticker: text("sticker", { enum: suggestionStickers }),
    text: text("text").notNull(),
    decidedAt: timestamp("decided_at"),
    createdAt: timestamp("created_at")
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [
    index("suggestion_page_idx").on(t.pageId),
    index("suggestion_book_idx").on(t.bookId),
    index("suggestion_author_idx").on(t.authorParentUserId),
    index("suggestion_decided_idx").on(t.decidedAt),
    check("suggestion_kind_check", oneOf(t.kind, suggestionKinds)),
    check("suggestion_sticker_check", oneOf(t.sticker, suggestionStickers)),
    // Stickers go on notes only.
    check("suggestion_sticker_on_note_check", sql`${t.kind} = 'note' OR ${t.sticker} IS NULL`),
  ],
);
