import { asc, inArray, sql } from "drizzle-orm";
import { bookRoomDeletion } from "../../schema";
import { authorize } from "../authorize";
import type { AccessContext } from "../context";

// Wiping the live editing rooms of deleted books and pages (SS-121). D1
// triggers queue a row in `book_room_deletion` whenever a book or a page is
// deleted, whatever deleted it (migration 0021). The nightly retention job
// runs `purgeDeletedBookRooms`, which asks each room to wipe itself (the whole
// book) or drop the deleted pages from its document and its snapshots, then
// deletes the rows. Rows of a family on legal hold wait, as for media.

/** What the retention job uses to reach a book's room: the Durable Object, through its binding. */
export interface BookRoomPurger {
  /** Delete everything the room stores (the document and every snapshot) and close its sockets. */
  wipe(bookId: string): Promise<void>;
  /** Remove these pages from the room's document, and every snapshot that held them. */
  removePages(bookId: string, pageIds: readonly string[]): Promise<void>;
}

export interface BookRoomPurgeResult {
  /** Rooms wiped whole. */
  readonly wiped: number;
  /** Rooms that dropped deleted pages. */
  readonly trimmed: number;
  /** Queue rows left for a family on legal hold. */
  readonly held: number;
}

/** Most rooms one nightly run works through. The rest wait for the next night. */
const nightlyLimit = 1000;

const notHeld = sql`NOT EXISTS (SELECT 1 FROM family f WHERE f.id = ${bookRoomDeletion.familyId} AND f.legal_hold)`;

/**
 * The nightly retention rule (SS-121): wipe or trim the room of every queued
 * book, oldest first, then delete its rows. Only the retention job
 * (`bookRoom.purge`). Throws on a room or D1 failure, so the sweep fails,
 * retries and alerts; rooms done before the failure stay done (a room wipes
 * idempotently).
 */
export async function purgeDeletedBookRooms(ctx: AccessContext, rooms: BookRoomPurger): Promise<BookRoomPurgeResult> {
  await authorize(ctx, "bookRoom.purge", { type: "database" }, { type: "book_room_deletion", id: null });
  const [heldRow] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(bookRoomDeletion)
    .where(sql`NOT ${notHeld}`);
  const rows = await ctx.db
    .select({ id: bookRoomDeletion.id, bookId: bookRoomDeletion.bookId, pageId: bookRoomDeletion.pageId })
    .from(bookRoomDeletion)
    .where(notHeld)
    .orderBy(asc(bookRoomDeletion.queuedAt))
    .limit(nightlyLimit);

  const byBook = new Map<string, { ids: string[]; whole: boolean; pages: Set<string> }>();
  for (const row of rows) {
    const entry = byBook.get(row.bookId) ?? { ids: [], whole: false, pages: new Set<string>() };
    entry.ids.push(row.id);
    if (row.pageId === null) entry.whole = true;
    else entry.pages.add(row.pageId);
    byBook.set(row.bookId, entry);
  }

  let wiped = 0;
  let trimmed = 0;
  for (const [bookId, entry] of byBook) {
    if (entry.whole) {
      await rooms.wipe(bookId);
      wiped++;
    } else {
      await rooms.removePages(bookId, [...entry.pages]);
      trimmed++;
    }
    // D1 binds at most 100 parameters per statement.
    for (let i = 0; i < entry.ids.length; i += 100) {
      await ctx.db.delete(bookRoomDeletion).where(inArray(bookRoomDeletion.id, entry.ids.slice(i, i + 100)));
    }
  }
  return { wiped, trimmed, held: Number(heldRow?.n ?? 0) };
}
