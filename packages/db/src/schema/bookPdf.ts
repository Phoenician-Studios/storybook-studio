import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { book } from "./book";
import { id, oneOf, timestamp } from "./columns";
import { bookPdfStatuses } from "./enums";
import { family } from "./family";

/**
 * A parent's screen PDF of an approved book (SS-104), made only when the
 * parent asks for it (grown-up PIN), stored in R2 under `export/` and read
 * only through a short-lived signed URL that also needs the parent's
 * session. It is for one content revision of the book: once the book
 * changes, it no longer downloads. Deleted by the hourly clean-up once
 * `expires_at` (24 hours, `retentionPeriods.bookPdfHours`) has passed, the
 * book changed or it failed, and with the book, the child or the family
 * (cascade). A trigger (migration 0026) queues the R2 key in
 * `media_deletion` whenever a row goes, however it goes. IDs, sizes and
 * times only: no title, no names, no content.
 */
export const bookPdf = sqliteTable(
  "book_pdf",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    /** The book's `content_revision` this PDF is of. */
    contentRevision: integer("content_revision").notNull(),
    status: text("status", { enum: bookPdfStatuses }).notNull().default("queued"),
    /** The R2 object key once rendered: `export/` and a random UUID, nothing else. */
    r2Key: text("r2_key").unique(),
    byteSize: integer("byte_size"),
    createdAt: timestamp("created_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
  },
  (t) => [
    index("book_pdf_book_idx").on(t.bookId),
    index("book_pdf_family_idx").on(t.familyId),
    index("book_pdf_expires_idx").on(t.expiresAt),
    check("book_pdf_status_check", oneOf(t.status, bookPdfStatuses)),
    check("book_pdf_byte_size_check", sql`${t.byteSize} is null or ${t.byteSize} > 0`),
    check("book_pdf_ready_check", sql`${t.status} <> 'ready' or (${t.r2Key} is not null and ${t.byteSize} is not null)`),
  ],
);
