import { retentionPeriods } from "@storybook-studio/policy";
import { and, desc, eq, gt, gte, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import { auditLog, book, bookPdf, mediaDeletion, moderationFlag } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { AccessDeniedError } from "./errors";
import { loadBookResource } from "./loaders";
import { clock, type MediaBucket, type MediaContext } from "./media/context";
import { isExportKey, newExportKey } from "./media/keys";
import { purgeQueuedMedia } from "./media/purge";
import { importSigningKey, signGrant, signedUrlTtlMs, verifyToken } from "./media/tokens";
import { loadPrintBookContent, type PrintBookContent } from "./printRender";
import { hiddenPictureInBook, type ReleasePictureOptions } from "./media/moderation";
import { keptForPrivatePrint, openBookFlagsWhere } from "./storyText";

// The parent's PDF of an approved book (SS-104; product plan §5 Digital, §7
// Media storage). docs/book-pdf.md has the whole flow:
//
// 1. The parent, with the grown-up PIN open, asks for it (`requestBookPdf`,
//    `book.downloadPdf`). Only an approved (or printed) book with no open
//    flag that holds a private print and no staff review hold qualifies,
//    checked in the same INSERT that queues it, at the book's current
//    content revision. The app then sends a `print-render.book-pdf` message.
// 2. The print job renders it (`startBookPdfRender`, `saveBookPdf`, as
//    `printJob.render`), re-checking the same gate, and the revision, when it
//    starts and in the write that marks it ready. The file goes to R2 under
//    `export/` (random key).
// 3. The parent sees it ready (`getBookPdf`) with a 5-minute signed URL; the
//    download (`readBookPdf`) needs that token AND the parent's session with
//    the grown-up PIN, and re-checks the gate and the revision, so a PDF of
//    a book that changed, or was sent back to review, never downloads.
//
// Children and invited co-authors are denied by the policy at every step;
// the screens never show them the button either. A row lasts at most 24
// hours (`retentionPeriods.bookPdfHours`); the hourly clean-up
// (`purgeBookPdfs`) deletes it earlier once out of date or failed. Deleting
// the book, a child or the family deletes the rows (cascade), and a trigger
// queues their R2 objects for deletion. Nothing here logs or stores the
// book's title, words or names.

/** The newest PDF a parent may ask for per family in 24 hours: Browser Rendering is scarce. */
export const bookPdfRequestsPerDay = 10;

/** A queued PDF not rendered after this long counts as failed, so the parent can ask again. */
export const bookPdfStaleQueueMs = 15 * 60 * 1000;

/**
 * How long a PDF row lives: `bookPdfHours` less one run of the hourly
 * clean-up, so the next run deletes it within the posted 24 hours.
 */
export const bookPdfTtlMs = (retentionPeriods.bookPdfHours - retentionPeriods.dataExportSweepHours) * 60 * 60 * 1000;

/** The download path's prefix: `/books/<bookId>/pdf/<token>`. */
export const bookPdfPath = (bookId: string, token: string): string => `/books/${encodeURIComponent(bookId)}/pdf/${token}`;

/** The book isn't approved, is held, or changed: no PDF for it now. Safe to show. */
export class BookPdfUnavailableError extends Error {
  override readonly name = "BookPdfUnavailableError";
}

/** More than `bookPdfRequestsPerDay` PDFs asked for by the family in 24 hours. */
export class BookPdfRateLimitedError extends Error {
  override readonly name = "BookPdfRateLimitedError";
}

/** Why the print job may not render (or store) a PDF now. A closed set, safe to log. */
export const bookPdfBlockReasons = ["unavailable", "not_queued", "missing"] as const;
export type BookPdfBlockReason = (typeof bookPdfBlockReasons)[number];

export class BookPdfBlockedError extends Error {
  override readonly name = "BookPdfBlockedError";
  constructor(readonly reason: BookPdfBlockReason) {
    super("Book PDF blocked");
  }
}

/**
 * SQL: the book may leave the app as a PDF now, at this content revision:
 * approved or printed, no staff review hold, and no open flag that holds a
 * private print (as `approveBook`: a personal-information flag the parent
 * kept for their private copy doesn't hold it). A legal hold doesn't stop
 * it: nothing visible changes for a family on hold.
 */
function pdfGate(bookId: string | SQL, revision: number | SQL, options: ReleasePictureOptions = {}): SQL {
  return sql`EXISTS (SELECT 1 FROM book gb WHERE gb.id = ${bookId}
      AND gb.status IN ('approved', 'printed')
      AND gb.review_hold IS NULL
      AND gb.content_revision = ${revision})
    AND NOT EXISTS (SELECT 1 FROM ${moderationFlag} WHERE ${openBookFlagsWhere(bookId)} AND NOT ${keptForPrivatePrint})
    AND NOT ${hiddenPictureInBook(bookId, options)}`;
}

async function gateHolds(ctx: AccessContext, bookId: string, revision: number, options: ReleasePictureOptions = {}): Promise<boolean> {
  const rows = await ctx.db
    .select({ id: book.id })
    .from(book)
    .where(and(eq(book.id, bookId), pdfGate(bookId, revision, options)));
  return rows.length > 0;
}

async function authorizeDownload(ctx: AccessContext, bookId: string): Promise<{ readonly revision: number }> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.downloadPdf", resource, {
    type: "book",
    id: bookId,
  });
  const [row] = await ctx.db.select({ revision: book.contentRevision }).from(book).where(eq(book.id, bookId));
  if (!row) throw new AccessDeniedError("not_found");
  return { revision: row.revision };
}

/** The family's parent that `book.downloadPdf` allowed, for the audit row. */
function parentOf(ctx: AccessContext): {
  readonly familyId: string;
  readonly parentUserId: string;
} {
  if (ctx.actor.kind !== "parent") throw new AccessDeniedError("not_found");
  return { familyId: ctx.actor.familyId, parentUserId: ctx.actor.parentUserId };
}

/** The newest row for the book at this revision that hasn't expired. */
async function currentRow(ctx: AccessContext, bookId: string, revision: number, now: Date) {
  const [row] = await ctx.db
    .select({
      id: bookPdf.id,
      status: bookPdf.status,
      r2Key: bookPdf.r2Key,
      byteSize: bookPdf.byteSize,
      createdAt: bookPdf.createdAt,
      expiresAt: bookPdf.expiresAt,
    })
    .from(bookPdf)
    .where(and(eq(bookPdf.bookId, bookId), eq(bookPdf.contentRevision, revision), gt(bookPdf.expiresAt, now)))
    .orderBy(desc(bookPdf.createdAt))
    .limit(1);
  return row ?? null;
}

export type BookPdfRequest =
  /** A new PDF was queued: send its `print-render.book-pdf` message. */
  | { readonly kind: "queued"; readonly bookPdfId: string }
  /** One is already being made, or ready, for this version of the book: nothing to send. */
  | { readonly kind: "preparing" }
  | { readonly kind: "ready" };

/**
 * Ask for the screen PDF of an approved book (`book.downloadPdf`: the
 * family's parent with the grown-up PIN, and VPC). Reuses a PDF already
 * being made or ready for the book's current version; otherwise queues a new
 * one, replacing the book's earlier PDFs, with the gate checked in the same
 * INSERT and an audit row (`book.pdf_requested`, IDs only). Throws
 * `BookPdfUnavailableError` when the book isn't approved or is held, and
 * `BookPdfRateLimitedError` after `bookPdfRequestsPerDay` in 24 hours.
 */
export async function requestBookPdf(
  ctx: AccessContext,
  bucket: MediaBucket,
  bookId: string,
  nowMs: number = Date.now(),
  options: ReleasePictureOptions = {},
): Promise<BookPdfRequest> {
  const { revision } = await authorizeDownload(ctx, bookId);
  const parent = parentOf(ctx);
  const now = new Date(nowMs);
  // SS-107: while moderation is on for the family, every picture must have passed it (`options`).
  if (!(await gateHolds(ctx, bookId, revision, options))) throw new BookPdfUnavailableError();

  const existing = await currentRow(ctx, bookId, revision, now);
  if (existing?.status === "ready") return { kind: "ready" };
  if (existing?.status === "queued" && nowMs - existing.createdAt.getTime() < bookPdfStaleQueueMs) return { kind: "preparing" };

  const since = new Date(nowMs - 24 * 60 * 60 * 1000);
  const [asked] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(auditLog)
    .where(and(eq(auditLog.familyId, parent.familyId), eq(auditLog.action, "book.pdf_requested"), gte(auditLog.occurredAt, since)));
  if (Number(asked?.n ?? 0) >= bookPdfRequestsPerDay) throw new BookPdfRateLimitedError();

  const id = crypto.randomUUID();
  const expiresAt = nowMs + bookPdfTtlMs;
  // The book's earlier PDFs go (a trigger queues their objects under `book-pdf:<id>`), unless the family is on legal hold.
  const earlier = await ctx.db.select({ id: bookPdf.id }).from(bookPdf).where(eq(bookPdf.bookId, bookId));
  const notHeld = sql`NOT COALESCE((SELECT legal_hold FROM family WHERE id = ${parent.familyId}), 1)`;
  await ctx.db.batch([
    ctx.db.delete(bookPdf).where(and(eq(bookPdf.bookId, bookId), notHeld)),
    ctx.db.insert(bookPdf).select(sql`
      SELECT ${id}, ${parent.familyId}, ${bookId}, ${revision}, 'queued', NULL, NULL, ${nowMs}, ${expiresAt}
      WHERE ${pdfGate(bookId, revision, options)}`),
    ctx.db.insert(auditLog).select(sql`
      SELECT ${crypto.randomUUID()}, ${nowMs}, ${parent.familyId}, 'parent', ${parent.parentUserId}, 'book.pdf_requested',
        'book', ${bookId}, ${JSON.stringify({ bookPdfId: id, contentRevision: revision })}
      WHERE EXISTS (SELECT 1 FROM book_pdf WHERE id = ${id})`),
  ]);
  for (const row of earlier) await purgeQueuedMedia(ctx.db, bucket, `book-pdf:${row.id}`);
  const [made] = await ctx.db.select({ id: bookPdf.id }).from(bookPdf).where(eq(bookPdf.id, id));
  // The book changed, or a flag or hold landed, between the check and the write.
  if (!made) throw new BookPdfUnavailableError();
  return { kind: "queued", bookPdfId: id };
}

export type BookPdfState =
  /** The book can't leave the app as a PDF now (not approved, held, or changed since). */
  | { readonly kind: "unavailable" }
  /** Approved, and no PDF asked for this version yet (or the last one expired). */
  | { readonly kind: "none" }
  | { readonly kind: "preparing" }
  /** Rendering failed, or took too long: the parent may ask again. */
  | { readonly kind: "failed" }
  /** Ready: `url` is a signed, 5-minute download link (with the session and PIN on top). */
  | {
      readonly kind: "ready";
      readonly url: string;
      readonly byteSize: number;
      readonly expiresAt: Date;
    };

/**
 * Where the book's PDF stands, for the parent's screen (`book.downloadPdf`).
 * When ready, signs a short-lived `book_pdf` token for it: never logged,
 * stored or emailed.
 */
export async function getBookPdf(ctx: AccessContext, media: MediaContext, bookId: string, options: ReleasePictureOptions = {}): Promise<BookPdfState> {
  const { revision } = await authorizeDownload(ctx, bookId);
  const nowMs = clock(media);
  // SS-107: a PDF made while moderation was off isn't handed out once it is on, until every picture passed.
  if (!(await gateHolds(ctx, bookId, revision, options))) return { kind: "unavailable" };
  const row = await currentRow(ctx, bookId, revision, new Date(nowMs));
  if (row === null) return { kind: "none" };
  if (row.status === "failed") return { kind: "failed" };
  if (row.status === "queued") return nowMs - row.createdAt.getTime() < bookPdfStaleQueueMs ? { kind: "preparing" } : { kind: "failed" };
  if (row.r2Key === null || row.byteSize === null) return { kind: "failed" };
  const key = await importSigningKey(media.signingSecret);
  const token = await signGrant(key, {
    op: "book_pdf",
    pid: row.id,
    key: row.r2Key,
    exp: nowMs + signedUrlTtlMs,
  });
  return {
    kind: "ready",
    url: bookPdfPath(bookId, token),
    byteSize: row.byteSize,
    expiresAt: row.expiresAt,
  };
}

export type BookPdfDownload =
  | {
      readonly ok: true;
      readonly body: ReadableStream<Uint8Array>;
      readonly size: number;
      readonly filename: string;
    }
  | { readonly ok: false; readonly status: 404; readonly reason: string };

const notFound = (reason: string): BookPdfDownload => ({
  ok: false,
  status: 404,
  reason,
});

/**
 * Stream the PDF a `book_pdf` token names, for the book in the path. Refuses
 * (404) a bad or expired token, one for another book, and a PDF that is gone,
 * expired, out of date (the book changed) or whose book is no longer
 * approved or is held. Throws AccessDeniedError when the actor may not
 * download it (a child, a co-author, another family, no grown-up PIN). The
 * PDF stays until it expires, so the parent can download it again.
 */
export async function readBookPdf(
  ctx: AccessContext,
  media: MediaContext,
  bookId: string,
  token: string,
  options: ReleasePictureOptions = {},
): Promise<BookPdfDownload> {
  const key = await importSigningKey(media.signingSecret);
  const nowMs = clock(media);
  const verified = await verifyToken(key, token, nowMs);
  if (!verified.ok) return notFound(verified.reason);
  const { grant } = verified;
  if (grant.op !== "book_pdf" || !isExportKey(grant.key)) return notFound("wrong_operation");

  const [owner] = await ctx.db
    .select({ bookId: bookPdf.bookId })
    .from(bookPdf)
    .where(and(eq(bookPdf.id, grant.pid), eq(bookPdf.r2Key, grant.key)));
  const resource = owner && owner.bookId === bookId ? await loadBookResource(ctx.db, bookId) : null;
  // A missing PDF, or one of another book, is "not found" (logged as a denial too, so a probe looks the same as someone else's).
  await authorize(ctx, "book.downloadPdf", resource, {
    type: "book_pdf",
    id: grant.pid,
  });

  const [row] = await ctx.db
    .select({
      id: bookPdf.id,
      r2Key: bookPdf.r2Key,
      byteSize: bookPdf.byteSize,
    })
    .from(bookPdf)
    .where(
      and(
        eq(bookPdf.id, grant.pid),
        eq(bookPdf.r2Key, grant.key),
        eq(bookPdf.status, "ready"),
        gt(bookPdf.expiresAt, new Date(nowMs)),
        pdfGate(bookId, sql`${bookPdf.contentRevision}`, options),
      ),
    );
  if (!row || row.r2Key === null || row.byteSize === null) return notFound("pdf_gone");

  const object = await media.bucket.get(row.r2Key);
  if (object === null) return notFound("object_missing");
  if (object.size !== row.byteSize) return notFound("size_mismatch");
  return {
    ok: true,
    body: object.body as ReadableStream<Uint8Array>,
    size: row.byteSize,
    // No title or names in the file name: it can turn up in download lists and logs.
    filename: `storybook-${new Date(nowMs).toISOString().slice(0, 10)}.pdf`,
  };
}

/** Load the PDF row and authorize `printJob.render` on its book. A missing row is denied like someone else's. */
async function authorizeRender(ctx: AccessContext, bookPdfId: string) {
  const [row] = await ctx.db
    .select({
      id: bookPdf.id,
      bookId: bookPdf.bookId,
      familyId: bookPdf.familyId,
      status: bookPdf.status,
      revision: bookPdf.contentRevision,
    })
    .from(bookPdf)
    .where(eq(bookPdf.id, bookPdfId));
  const resource = row ? await loadBookResource(ctx.db, row.bookId) : null;
  await authorize(ctx, "printJob.render", resource, {
    type: "book_pdf",
    id: bookPdfId,
  });
  if (!row) throw new Error("authorize() lets a missing book PDF through");
  return row;
}

export type BookPdfRenderStart =
  | { readonly kind: "render"; readonly content: PrintBookContent }
  /** Already rendered (a repeat delivery): nothing to do. */
  | { readonly kind: "already_rendered" };

/**
 * For the print job (`printJob.render`): check that a queued PDF may still
 * be made (the gate, at the revision it was asked for) and load what it
 * draws. Throws `BookPdfBlockedError` with a reason code when it may not.
 */
export async function startBookPdfRender(ctx: AccessContext, bucket: MediaBucket, bookPdfId: string): Promise<BookPdfRenderStart> {
  const row = await authorizeRender(ctx, bookPdfId);
  if (row.status === "ready") return { kind: "already_rendered" };
  if (row.status !== "queued") throw new BookPdfBlockedError("not_queued");
  if (!(await gateHolds(ctx, row.bookId, row.revision))) throw new BookPdfBlockedError("unavailable");
  const content = await loadPrintBookContent(ctx, bucket, row.bookId);
  if (content === null) throw new BookPdfBlockedError("missing");
  return { kind: "render", content };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * Store a rendered PDF and mark it ready, re-checking the gate and the
 * revision in the same write. If that refuses (the book changed, or a flag
 * or hold landed while rendering), the object is deleted again and
 * `BookPdfBlockedError` is thrown. A repeat delivery after success does
 * nothing.
 */
export async function saveBookPdf(ctx: AccessContext, bucket: MediaBucket, bookPdfId: string, pdf: Uint8Array): Promise<void> {
  const row = await authorizeRender(ctx, bookPdfId);
  if (row.status === "ready") return;
  if (row.status !== "queued") throw new BookPdfBlockedError("not_queued");
  if (pdf.byteLength === 0) throw new BookPdfBlockedError("missing");
  const key = newExportKey();
  await bucket.put(key, toArrayBuffer(pdf), {
    httpMetadata: { contentType: "application/pdf" },
    onlyIf: { etagDoesNotMatch: "*" },
  });
  let marked: readonly { id: string }[] = [];
  try {
    marked = await ctx.db
      .update(bookPdf)
      .set({ status: "ready", r2Key: key, byteSize: pdf.byteLength })
      .where(and(eq(bookPdf.id, bookPdfId), eq(bookPdf.status, "queued"), pdfGate(row.bookId, row.revision)))
      .returning({ id: bookPdf.id });
  } finally {
    if (marked.length === 0) await bucket.delete(key);
  }
  if (marked.length === 0) {
    const [after] = await ctx.db.select({ status: bookPdf.status }).from(bookPdf).where(eq(bookPdf.id, bookPdfId));
    if (after?.status === "ready") return;
    throw new BookPdfBlockedError(after ? "unavailable" : "missing");
  }
}

/**
 * The app couldn't send the render message for a PDF it just queued (the
 * queue binding is missing, or the send failed): mark it failed straight
 * away, so the parent's screen says so and asking again queues a new one,
 * rather than showing "getting ready" for a PDF nobody will render.
 * `book.downloadPdf`, like the request; only a queued PDF of that book.
 */
export async function abandonBookPdf(ctx: AccessContext, bookId: string, bookPdfId: string): Promise<void> {
  await authorizeDownload(ctx, bookId);
  await ctx.db
    .update(bookPdf)
    .set({ status: "failed" })
    .where(and(eq(bookPdf.id, bookPdfId), eq(bookPdf.bookId, bookId), eq(bookPdf.status, "queued")));
}

/** The book can't be laid out, or the render failed for good: mark it failed, so the parent can ask again. */
export async function recordBookPdfFailure(ctx: AccessContext, bookPdfId: string): Promise<void> {
  await authorizeRender(ctx, bookPdfId);
  await ctx.db
    .update(bookPdf)
    .set({ status: "failed" })
    .where(and(eq(bookPdf.id, bookPdfId), eq(bookPdf.status, "queued")));
}

/**
 * Rows per R2 delete call and per DELETE. D1 binds at most 100 parameters
 * per statement, and the queue clean-up binds two per row (its request ID
 * and its key), so 50.
 */
const purgeChunk = 50;
/** Most chunks one run works through. The rest wait for the next hour. */
const maxPurgeChunks = 50;

const familyNotHeld = sql`NOT EXISTS (SELECT 1 FROM family f WHERE f.id = ${bookPdf.familyId} AND f.legal_hold)`;

/** Rows due for deletion: expired, failed, or out of date (the book changed, or isn't approved any more). */
function dueAt(now: Date): SQL {
  return or(
    lte(bookPdf.expiresAt, now),
    eq(bookPdf.status, "failed"),
    sql`NOT EXISTS (SELECT 1 FROM book pb WHERE pb.id = ${bookPdf.bookId} AND pb.status IN ('approved', 'printed') AND pb.content_revision = ${bookPdf.contentRevision})`,
  ) as SQL;
}

export interface BookPdfPurgeResult {
  /** PDFs deleted (object and row). */
  readonly deleted: number;
  /** Due but kept: the family is on legal hold. */
  readonly held: number;
}

/**
 * The hourly clean-up of the parents' book PDFs (SS-104, retention schedule
 * row `book_pdfs`): delete every PDF that is 24 hours old, failed or out of
 * date, object first, then its row. Only the retention job may run it
 * (`retention.purgeBookPdfs`). Skips families on legal hold. Throws on an R2
 * or D1 failure, so the run fails and alerts; what was deleted stays deleted.
 */
export async function purgeBookPdfs(ctx: AccessContext, bucket: MediaBucket, now: Date = new Date()): Promise<BookPdfPurgeResult> {
  await authorize(ctx, "retention.purgeBookPdfs", { type: "database" }, { type: "book_pdf", id: null });
  let deleted = 0;
  for (let i = 0; i < maxPurgeChunks; i++) {
    const rows = await ctx.db
      .select({ id: bookPdf.id, r2Key: bookPdf.r2Key })
      .from(bookPdf)
      .where(and(dueAt(now), familyNotHeld))
      .orderBy(bookPdf.expiresAt)
      .limit(purgeChunk);
    if (rows.length === 0) break;
    const keys = rows.flatMap((r) => (r.r2Key === null ? [] : [r.r2Key]));
    if (keys.length > 0) await bucket.delete(keys);
    const ids = rows.map((r) => r.id);
    await ctx.db.batch([
      ctx.db.delete(bookPdf).where(and(inArray(bookPdf.id, ids), familyNotHeld)),
      // The delete trigger queued the objects we just deleted: nothing left to purge for them.
      ctx.db.delete(mediaDeletion).where(
        and(
          inArray(
            mediaDeletion.requestId,
            ids.map((id) => `book-pdf:${id}`),
          ),
          keys.length > 0 ? inArray(mediaDeletion.r2Key, keys) : sql`0`,
        ),
      ),
    ]);
    deleted += rows.length;
  }
  const [held] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(bookPdf)
    .where(and(dueAt(now), sql`NOT ${familyNotHeld}`));
  return { deleted, held: Number(held?.n ?? 0) };
}
