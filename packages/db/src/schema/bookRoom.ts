import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { timestamp } from "./columns";

/**
 * The live editing rooms waiting to be wiped (SS-121). Each book's Yjs
 * document and its version snapshots live in the book's Durable Object
 * (workers/book-room), which no D1 batch can reach. So two triggers fill this
 * outbox whenever D1 deletes a book or a page, on every deletion path (a
 * parent deleting a child or the account, a withdrawal, an inactive account,
 * an untouched draft) and inside the same transaction: migration
 * 0021_add_book_room_deletion.sql. The nightly retention job
 * (`purgeDeletedBookRooms`) then wipes the room (a whole book) or removes the
 * page from it, and deletes the row. IDs and times only; no foreign keys, so
 * a row outlives what it points at. `family_id` is kept so a legal hold set
 * later still pauses the wipe, as for media (SS-66).
 */
export const bookRoomDeletion = sqliteTable(
  "book_room_deletion",
  {
    id: text("id").primaryKey(),
    bookId: text("book_id").notNull(),
    /** Null: wipe the whole room. Otherwise remove this page from the book's document. */
    pageId: text("page_id"),
    familyId: text("family_id"),
    queuedAt: timestamp("queued_at").notNull(),
  },
  (t) => [index("book_room_deletion_book_idx").on(t.bookId), index("book_room_deletion_queued_idx").on(t.queuedAt)],
);
