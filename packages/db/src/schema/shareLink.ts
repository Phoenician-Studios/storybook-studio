import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { book } from "./book";
import { id, timestamp } from "./columns";
import { family } from "./family";

/**
 * A private family share link to an approved book (SS-103): view-only, for
 * one content revision of the book, until `expires_at` or until it is turned
 * off (`revoked_at`). The link's secret exists only in the link: this holds
 * its SHA-256. IDs, dates and that hash only: no title, no names, nobody who
 * opened it.
 *
 * A trigger (migration 0039) turns off every link of a family in the same
 * statement that withdraws its `share_links` or `vpc` consent, so giving the
 * consent again never brings a link back. Rows go with the book and the
 * family (cascade), and the hourly clean-up deletes the ones that ran out,
 * were turned off or are of an older version of the book.
 */
export const shareLink = sqliteTable(
  "share_link",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    /** SHA-256 (hex) of the link's secret. The secret itself is never stored or logged. */
    tokenHash: text("token_hash").notNull().unique(),
    /** The book's `content_revision` the parent approved this link for. */
    contentRevision: integer("content_revision").notNull(),
    createdAt: timestamp("created_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    revokedAt: timestamp("revoked_at"),
  },
  (t) => [index("share_link_book_idx").on(t.bookId), index("share_link_family_idx").on(t.familyId), index("share_link_expires_idx").on(t.expiresAt)],
);
