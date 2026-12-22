import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { book } from "./book";
import { id, oneOf, timestamp } from "./columns";
import { shareViewBrowsers, shareViewDevices } from "./enums";
import { family } from "./family";

/**
 * A private family share link to an approved book (SS-103): view-only, for
 * one content revision of the book, until `expires_at` or until it is turned
 * off (`revoked_at`). The link's secret exists only in the link: this holds
 * its SHA-256. IDs, dates and that hash only: no title, no names, nobody who
 * opened it (`share_link_view` counts the views).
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

/**
 * When a share link was opened (SS-105): the minute, the kind of device and
 * the browser family, with how many times. Nothing about who: never an IP
 * address, a user agent, a location, a cookie or any other identifier of the
 * visitor (a test fails if a column is added). One row holds every view in
 * the same minute from the same kind of device, so reloading adds to a count
 * instead of adding rows.
 *
 * Rows go with their link (cascade), so also with the book and the family.
 */
export const shareLinkView = sqliteTable(
  "share_link_view",
  {
    shareLinkId: text("share_link_id")
      .notNull()
      .references(() => shareLink.id, { onDelete: "cascade" }),
    /** The start of the minute (of the hour, once a link has very many rows). */
    viewedAt: timestamp("viewed_at").notNull(),
    device: text("device", { enum: shareViewDevices }).notNull(),
    browser: text("browser", { enum: shareViewBrowsers }).notNull(),
    views: integer("views").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.shareLinkId, t.viewedAt, t.device, t.browser] }),
    check("share_link_view_device_check", oneOf(t.device, shareViewDevices)),
    check("share_link_view_browser_check", oneOf(t.browser, shareViewBrowsers)),
    check("share_link_view_views_check", sql`${t.views} > 0`),
  ],
);
