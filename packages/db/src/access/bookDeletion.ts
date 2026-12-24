import { eq, sql } from "drizzle-orm";
import { asset, auditLog, book } from "../schema";
import { authorize } from "./authorize";
import { DeletionOnHoldError, isOnLegalHold, notOnLegalHold } from "./childDeletion";
import type { AccessContext } from "./context";
import { dataExportDeletionStatements } from "./dataExport/store";
import { AccessDeniedError } from "./errors";
import { loadBookResource } from "./loaders";
import type { MediaBucket } from "./media/context";
import { purgeQueuedMedia, queueAssetMedia } from "./media/purge";

/** The book is on a paid order that hasn't shipped yet (SS-230), so its files are still needed. */
export class BookOnOrderError extends Error {
  override readonly name = "BookOnOrderError";
  constructor() {
    super("The book is being printed");
  }
}

/** SQL: a copy of the book is paid for and not shipped yet. */
const onOrder = (bookId: string) => sql`EXISTS (SELECT 1 FROM order_item oi JOIN orders o ON o.id = oi.order_id
  WHERE oi.book_id = ${bookId} AND o.status IN ('paid', 'in_production'))`;

export interface BookDeletion {
  readonly pages: number;
  readonly files: number;
  /** Files whose R2 objects are left for the nightly deleted-media rule. */
  readonly filesPending: number;
}

/**
 * Delete one of the family's books, finished or not (SS-230): its pages,
 * plan, cover, files, narration, AI-use log, share links and PDFs (cascade),
 * with the R2 objects straight after, and the family's download ZIPs, which
 * hold copies of its drawings. Its live editing room is wiped by the nightly
 * `book-rooms` rule (a D1 trigger queues it). Characters saved from it are
 * the family's and stay. The parent only, behind the grown-up PIN; it needs
 * no consent, since a parent can always delete. Refused on a legal hold and
 * while a printed copy is on its way to be made. The audit row holds IDs and
 * counts only.
 */
export async function deleteBook(ctx: AccessContext, media: { readonly bucket: MediaBucket }, bookId: string): Promise<BookDeletion> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.delete", resource, { type: "book", id: bookId });
  if (resource === null || ctx.actor.kind !== "parent") throw new Error("authorize() lets only a parent delete a book that exists");
  const { familyId } = resource.family;
  await refuseIfKept(ctx, familyId, bookId);

  const requestId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  // Checked again in SQL when the batch runs.
  const guard = sql`${notOnLegalHold(familyId)} AND NOT ${onOrder(bookId)}`;
  const assets = sql`asset.book_id = ${bookId} AND ${guard}`;
  await ctx.db.batch([
    // insert().select() lists every column in schema order (schema/safety.ts). First, so its counts see the rows.
    ctx.db.insert(auditLog).select(sql`
      SELECT ${auditId}, ${Date.now()}, ${familyId}, 'parent', ${ctx.actor.parentUserId}, 'book.deleted', 'book', ${bookId},
        json_object(
          'pages', (SELECT count(*) FROM page WHERE page.book_id = ${bookId}),
          'files', (SELECT count(*) FROM asset WHERE asset.book_id = ${bookId}))
      WHERE EXISTS (SELECT 1 FROM book WHERE id = ${bookId}) AND ${guard}`),
    queueAssetMedia(ctx.db, requestId, assets),
    ...dataExportDeletionStatements(ctx.db, familyId, requestId, guard),
    ctx.db.delete(asset).where(assets),
    ctx.db.delete(book).where(sql`${book.id} = ${bookId} AND ${guard}`),
  ]);

  const [written] = await ctx.db.select({ metadata: auditLog.metadata }).from(auditLog).where(eq(auditLog.id, auditId));
  if (!written) {
    // A hold or an order made, or the book deleted, between the check and the batch: nothing was written.
    await refuseIfKept(ctx, familyId, bookId);
    throw new AccessDeniedError("not_found");
  }
  const counts = written.metadata ?? {};
  return {
    pages: Number(counts.pages ?? 0),
    files: Number(counts.files ?? 0),
    filesPending: await purgeQueuedMedia(ctx.db, media.bucket, requestId),
  };
}

async function refuseIfKept(ctx: AccessContext, familyId: string, bookId: string): Promise<void> {
  if (await isOnLegalHold(ctx.db, familyId)) throw new DeletionOnHoldError();
  const row = await ctx.db.get<{ ordered: number }>(sql`SELECT ${onOrder(bookId)} AS ordered`);
  if (Number(row?.ordered ?? 0) === 1) throw new BookOnOrderError();
}
