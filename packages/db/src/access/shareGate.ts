import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { moderationFlag } from "../schema";
import { hiddenPictureInBook, type ReleasePictureOptions } from "./media/moderation";
import { openBookFlagsWhere } from "./storyText";

// When a book may be shown outside the family through a share link (SS-103),
// in SQL, so creating a link, opening it and serving each of its pictures all
// ask the same question of the book as it is at that moment. Internal.

/**
 * The book may be shared now, at this content revision: approved or printed,
 * no staff review hold, no open flag (a personal-information flag the parent
 * kept for their private print still counts: a share link is not private
 * print, SS-173), no hidden picture, and the family not on legal hold
 * (interim legal positions, SS-108: a hold suspends sharing).
 */
export function shareGate(bookId: string | SQL, revision: number | SQL, options: ReleasePictureOptions = {}): SQL {
  return sql`(EXISTS (SELECT 1 FROM book gb JOIN family gf ON gf.id = gb.family_id WHERE gb.id = ${bookId}
      AND gb.status IN ('approved', 'printed')
      AND gb.review_hold IS NULL
      AND gb.content_revision = ${revision}
      AND NOT gf.legal_hold)
    AND NOT EXISTS (SELECT 1 FROM ${moderationFlag} WHERE ${openBookFlagsWhere(bookId)})
    AND NOT ${hiddenPictureInBook(bookId, options)})`;
}

/**
 * The share link works right now for this book: not turned off (withdrawing
 * a consent turns it off, migration 0039), not run out, and the book may
 * still be shared as the parent approved it.
 */
export function shareLinkWorks(shareLinkId: string, bookId: SQLWrapper, nowMs: number): SQL {
  return sql`EXISTS (SELECT 1 FROM share_link sl WHERE sl.id = ${shareLinkId} AND sl.book_id = ${bookId}
    AND sl.revoked_at IS NULL AND sl.expires_at > ${nowMs}
    AND ${shareGate(sql`sl.book_id`, sql`sl.content_revision`)})`;
}
