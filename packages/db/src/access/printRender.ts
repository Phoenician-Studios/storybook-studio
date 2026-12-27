import { layoutHasPicture } from "@storybook-studio/book-layout";
import { and, asc, eq, inArray, not, sql, type SQL } from "drizzle-orm";
import { aiUseLog, asset, book, cover, family, mediaDeletion, moderationFlag, orderItem, page, printJob, theme } from "../schema";
import type { ageBands, pageLayouts, printProducts } from "../schema";
import { authorize } from "./authorize";
import { creditedAuthors } from "./bookCredits";
import type { AccessContext } from "./context";
import { loadBookResource } from "./loaders";
import type { MediaBucket } from "./media/context";
import { newMediaKey } from "./media/keys";
import { notOnLegalHold } from "./childDeletion";
import { purgeQueuedMedia, queueAssetMedia } from "./media/purge";
import { creditedAiUse, creditReadFeatures } from "./aiVersions";
import { draftUndone } from "./draftAccess";
import { hiddenPictureInBook, type ReleasePictureOptions } from "./media/moderation";
import { originalArtDrawings, shownPictures } from "./shownPictures";
import { keptForPrivatePrint, openBookFlagsWhere } from "./storyText";

// Print rendering (SS-97), for the print-render queue's consumer, which acts
// as the `print` system actor (packages/policy: `printJob.render` only, and
// only while the family has VPC). A job may run hours after it was queued, so
// the render gate is checked here, on the server, every time: when the job
// starts (`startPrintRender`, in the same UPDATE that claims the job) and
// again in the write that stores the PDFs (`savePrintRender`), so a flag,
// hold or un-approval that lands while Chromium runs still stops it.
//
// The gate: the book is approved (the parent approval gate, grown-up PIN,
// SS-65/SS-106); it has no open moderation flag that holds a private print
// (fan art, unsafe images, story text, user reports: anything but a dropped
// AI output or a personal-information flag the parent kept, SS-173, the same
// rule as `approveBook`); no staff review hold (SS-110); and the family is
// not on legal hold (SS-167). While image moderation is switched on for the
// family, every picture the book shows must also have passed it (SS-184): the
// caller passes a `pictureRule` that asks the family's moderation switch, and
// an `unchecked` picture then holds the job too, the same rule as the release
// gate (`releasePictureOptions` in apps/web). It is asked again before the
// store, so a switch-on while Chromium runs still stops it.
//
// The PDFs are book assets of kind `print_pdf`, so deleting the book, the
// child (childDeletion.ts) or the account deletes them with their R2 objects;
// the `print-files` retention rule (`purgeExpiredPrintFiles`) deletes them
// after delivery, shipping or a cancellation. Nothing here logs or returns
// anything to a log: the consumer logs IDs and reason codes only.

type Layout = (typeof pageLayouts)[number];
type Product = (typeof printProducts)[number];
type AgeBand = (typeof ageBands)[number];

/** Why a print job may not render now. Safe to log: a closed set, no content. */
export const printRenderBlockReasons = [
  "not_approved",
  "flagged",
  "review_hold",
  "legal_hold",
  "job_closed",
  "book_missing",
  /** SS-107: a page or the cover shows an image moderation holds or blocked. */
  "picture_hidden",
  /**
   * SS-184: image moderation is switched on for the family and a picture the
   * book shows hasn't passed it yet (a drawing saved, or a book approved,
   * before the switch-on). Nothing in the job can check it: the parent's
   * release check (`releasePictureOptions`) does, or staff.
   */
  "picture_unchecked",
] as const;
export type PrintRenderBlockReason = (typeof printRenderBlockReasons)[number];

export class PrintRenderBlockedError extends Error {
  override readonly name = "PrintRenderBlockedError";
  constructor(readonly reason: PrintRenderBlockReason) {
    super("Print render blocked");
  }
}

/** Statuses a job renders from. A retry after a crash finds it `rendering`. */
const renderableStatuses = ["queued", "rendering", "preflight_failed"] as const;
/** Statuses after a successful render: a repeat delivery does nothing. */
const doneStatuses = ["rendered", "submitted", "in_production", "shipped", "delivered"] as const;
/** Book statuses that may print: approved, or printed before (a reprint). */
const printableBookStatuses = ["approved", "printed"] as const;

/**
 * Asks whether every picture must have passed image moderation for the
 * family's book (SS-184): `{ picturesMustPass: true }` while moderation is
 * switched on for the family, `{}` while it is off. The jobs Worker builds it
 * from the same moderator and flag the web app's release gate uses. It may
 * throw (the flag service is down): the job then retries.
 */
export type PrintPictureRule = (scope: { readonly familyId: string }) => Promise<ReleasePictureOptions>;

export interface PrintRenderOptions {
  /** Omitted: moderation counts as off, so held and blocked pictures stop the job but `unchecked` ones don't. */
  readonly pictureRule?: PrintPictureRule;
}

/** SQL: the book may be printed now (see the gate above). */
function renderGate(bookId: string, pictures: ReleasePictureOptions = {}): SQL {
  return sql`EXISTS (SELECT 1 FROM book gb JOIN family gf ON gf.id = gb.family_id
      WHERE gb.id = ${bookId}
        AND gb.status IN ('approved', 'printed')
        AND gb.review_hold IS NULL
        AND NOT gf.legal_hold)
    AND NOT EXISTS (SELECT 1 FROM ${moderationFlag} WHERE ${openBookFlagsWhere(bookId)} AND NOT ${keptForPrivatePrint})
    AND NOT ${hiddenPictureInBook(bookId, pictures)}`;
}

/** Which part of the gate fails, for the log. Read after the gated write refused. */
async function blockReason(ctx: AccessContext, bookId: string, pictures: ReleasePictureOptions = {}): Promise<PrintRenderBlockReason> {
  const [row] = await ctx.db
    .select({ status: book.status, hold: book.reviewHold, legalHold: family.legalHold })
    .from(book)
    .innerJoin(family, eq(family.id, book.familyId))
    .where(eq(book.id, bookId));
  if (!row) return "book_missing";
  if (row.legalHold) return "legal_hold";
  if (row.hold !== null) return "review_hold";
  if (!printableBookStatuses.some((s) => s === row.status)) return "not_approved";
  const [hidden] = await ctx.db.select({ id: book.id }).from(book).where(and(eq(book.id, bookId), hiddenPictureInBook(bookId)));
  if (hidden) return "picture_hidden";
  if (pictures.picturesMustPass === true) {
    const [unchecked] = await ctx.db.select({ id: book.id }).from(book).where(and(eq(book.id, bookId), hiddenPictureInBook(bookId, pictures)));
    if (unchecked) return "picture_unchecked";
  }
  return "flagged";
}

interface JobRow {
  readonly id: string;
  readonly status: string;
  readonly bookId: string | null;
  readonly product: Product;
}

async function loadJob(ctx: AccessContext, printJobId: string): Promise<JobRow | null> {
  const [row] = await ctx.db
    .select({ id: printJob.id, status: printJob.status, bookId: orderItem.bookId, product: orderItem.product })
    .from(printJob)
    .innerJoin(orderItem, eq(orderItem.id, printJob.orderItemId))
    .where(eq(printJob.id, printJobId));
  return row ?? null;
}

/** Load the job and authorize `printJob.render` on its book. A missing job or book is denied like someone else's. */
async function authorizeJob(ctx: AccessContext, printJobId: string): Promise<JobRow & { readonly bookId: string; readonly familyId: string }> {
  const job = await loadJob(ctx, printJobId);
  const resource = job?.bookId ? await loadBookResource(ctx.db, job.bookId) : null;
  await authorize(ctx, "printJob.render", resource, { type: "print_job", id: printJobId });
  if (job === null || job.bookId === null || resource === null) throw new Error("authorize() lets a missing print job through");
  return { ...job, bookId: job.bookId, familyId: resource.family.familyId };
}

/** The picture rule for the job's family, asked fresh on every call (the switch may flip between start and store). */
async function picturesFor(job: { readonly familyId: string }, options: PrintRenderOptions): Promise<ReleasePictureOptions> {
  return options.pictureRule ? options.pictureRule({ familyId: job.familyId }) : {};
}

/** A picture to place on a page or the cover: the file's bytes, never a URL. */
export interface PrintImage {
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

export interface PrintStoryPage {
  readonly layout: Layout;
  /** The page's words, exactly as saved. */
  readonly text: string;
  /** The picture the page shows: the child's drawing, or the AI version chosen for it (SS-86). */
  readonly picture: PrintImage | null;
  /** True when the picture is an AI version: print labels it (CLAUDE.md: label all AI output). */
  readonly aiPicture: boolean;
}

/** A drawing in the "Original art" spread (SS-131): a page's kept original, which the page prints an AI version of. */
export interface PrintOriginalArt {
  /** The story page it belongs to (1-based), for its caption. */
  readonly page: number;
  readonly picture: PrintImage;
}

export type PrintAuthor =
  | { readonly kind: "child"; readonly nickname: string; readonly ageBand: AgeBand }
  | { readonly kind: "grown_up"; readonly displayName: string };

export interface PrintRenderInput {
  readonly printJobId: string;
  readonly product: Product;
  readonly title: string;
  readonly pages: readonly PrintStoryPage[];
  readonly cover: {
    readonly title: string;
    readonly backBlurb: string;
    readonly dedication: string;
    readonly frontImage: PrintImage | null;
  };
  readonly themeKey: string | null;
  /**
   * Who is credited on the book's pages (SS-92: never everyone on the book),
   * in order of their first page. Nickname and age band for children (never
   * more); grown-ups as "A grown-up".
   */
  readonly authors: readonly PrintAuthor[];
  /** Who wrote and who drew the pages, for the cover's book credit (`bookCreditLine`, SS-92). */
  readonly writers: readonly PrintAuthor[];
  readonly illustrators: readonly PrintAuthor[];
  readonly finishedOn: Date;
  readonly usedAiHelpers: boolean;
  /** AI drafted words the author kept (SS-240). */
  readonly wordsDraftedByAi: boolean;
  /** A page prints a picture AI made from its words (SS-237): the credits name an AI helper for pictures. */
  readonly aiMadePictures: boolean;
  /**
   * The "Original art" spread's drawings, in page order (SS-131): empty unless
   * the grown-up chose the spread when approving, and the book has pages that
   * print an AI version.
   */
  readonly originalArt: readonly PrintOriginalArt[];
}

/** What print draws for a book: everything in `PrintRenderInput` but the job and its product. */
export type PrintBookContent = Omit<PrintRenderInput, "printJobId" | "product">;

export type PrintRenderStart = { readonly kind: "render"; readonly input: PrintRenderInput } | { readonly kind: "already_rendered" };

async function readImage(bucket: MediaBucket, key: string | null, contentType: string | null): Promise<PrintImage | null> {
  if (key === null) return null;
  const object = await bucket.get(key);
  // A drawing row without its object is a broken book: fail (and retry, then alert) rather than print a blank.
  if (object === null) throw new PrintImageMissingError();
  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
  return { bytes, contentType: contentType ?? object.httpMetadata?.contentType ?? "application/octet-stream" };
}

export class PrintImageMissingError extends Error {
  override readonly name = "PrintImageMissingError";
}

/**
 * Claim a print job for rendering and load what the renderer needs. Checks
 * the render gate in the same UPDATE that marks the job `rendering`, and
 * throws `PrintRenderBlockedError` (with a reason code) when anything holds
 * the book. A job already rendered returns `already_rendered`, so a repeat
 * delivery does nothing.
 */
export async function startPrintRender(
  ctx: AccessContext,
  bucket: MediaBucket,
  printJobId: string,
  options: PrintRenderOptions = {},
): Promise<PrintRenderStart> {
  const job = await authorizeJob(ctx, printJobId);
  if (doneStatuses.some((s) => s === job.status)) return { kind: "already_rendered" };
  if (!renderableStatuses.some((s) => s === job.status)) throw new PrintRenderBlockedError("job_closed");
  const pictures = await picturesFor(job, options);

  const claimed = await ctx.db
    .update(printJob)
    .set({ status: "rendering", updatedAt: new Date() })
    .where(and(eq(printJob.id, printJobId), inArray(printJob.status, renderableStatuses), renderGate(job.bookId, pictures)))
    .returning({ id: printJob.id });
  if (claimed.length === 0) {
    const current = await loadJob(ctx, printJobId);
    if (current && doneStatuses.some((s) => s === current.status)) return { kind: "already_rendered" };
    if (current && !renderableStatuses.some((s) => s === current.status)) throw new PrintRenderBlockedError("job_closed");
    throw new PrintRenderBlockedError(await blockReason(ctx, job.bookId, pictures));
  }

  const content = await loadPrintBookContent(ctx, bucket, job.bookId);
  if (content === null) throw new PrintRenderBlockedError("book_missing");
  return { kind: "render", input: { printJobId, product: job.product, ...content } };
}

/**
 * What print draws for a book, whatever the file: the print job's PDFs
 * (SS-97) and the parent's screen PDF (SS-104). Internal: call it only after
 * authorize() allowed `printJob.render` on the book, and after the gate.
 * Null when the book is gone.
 */
export async function loadPrintBookContent(ctx: AccessContext, bucket: MediaBucket, bookId: string): Promise<PrintBookContent | null> {
  const [[bookRow], pages, [coverRow], [themeRow]] = await ctx.db.batch([
    ctx.db.select({ title: book.title, mode: book.mode, updatedAt: book.updatedAt, originalArtSpread: book.originalArtSpread }).from(book).where(eq(book.id, bookId)),
    ctx.db
      .select({
        id: page.id,
        layout: page.layout,
        text: page.text,
        drawingKey: asset.r2Key,
        drawingType: asset.contentType,
        drawingAssetId: page.drawingAssetId,
      })
      .from(page)
      .leftJoin(asset, eq(asset.id, page.drawingAssetId))
      .where(eq(page.bookId, bookId))
      .orderBy(asc(page.position)),
    ctx.db
      .select({ title: cover.title, backBlurb: cover.backBlurb, dedication: cover.dedication, imageKey: asset.r2Key, imageType: asset.contentType })
      .from(cover)
      .leftJoin(asset, eq(asset.id, cover.frontImageAssetId))
      .where(eq(cover.bookId, bookId)),
    ctx.db.select({ key: theme.paletteKey }).from(theme).where(eq(theme.bookId, bookId)),
  ]);
  if (!bookRow) return null;

  // The picture each page shows: a chosen AI version made from the page's current original, else the original (SS-86).
  const pageIds = pages.map((p) => p.id);
  const shown = await shownPictures(ctx.db, pages);
  // The book credit follows getBookAiState (SS-172): credited helpers logged on a current page, and
  // AI versions the pages show. Magic Polish counts only through a shown version ("Keep my drawing"
  // gives the credit back); read-aloud never counts.
  const used =
    pageIds.length === 0
      ? []
      : await ctx.db
          .selectDistinct({ pageId: aiUseLog.pageId, feature: aiUseLog.feature })
          .from(aiUseLog)
          .where(and(eq(aiUseLog.bookId, bookId), inArray(aiUseLog.pageId, pageIds), inArray(aiUseLog.feature, [...creditReadFeatures]), not(draftUndone)));

  const aiUse = creditedAiUse(bookRow.mode, used);

  const printPages: PrintStoryPage[] = [];
  for (const [i, p] of pages.entries()) {
    const picture = shown[i] ?? null;
    printPages.push({
      layout: p.layout,
      text: p.text,
      picture: picture ? await readImage(bucket, picture.key, picture.contentType) : null,
      aiPicture: picture?.ai ?? false,
    });
  }

  // The "Original art" spread (SS-131), when the grown-up chose it at approval: each AI page's kept original.
  const originalArt: PrintOriginalArt[] = [];
  if (bookRow.originalArtSpread) {
    for (const drawing of originalArtDrawings(pages, shown)) {
      const picture = await readImage(bucket, drawing.key, drawing.contentType);
      if (picture) originalArt.push({ page: drawing.page, picture });
    }
  }

  // The credits come from the pages (SS-92): someone on the book who made no page isn't an author.
  const credited = await creditedAuthors(ctx.db, bookId);

  // One title everywhere in the file, the copyright page included (SS-221): the cover's, where the app saves what the
  // family types, else the book's own name. The release gate checks both.
  const title = coverRow?.title.trim() ? coverRow.title : bookRow.title;

  return {
    title,
    pages: printPages,
    cover: {
      title,
      backBlurb: coverRow?.backBlurb ?? "",
      dedication: coverRow?.dedication ?? "",
      frontImage: coverRow ? await readImage(bucket, coverRow.imageKey, coverRow.imageType) : null,
    },
    themeKey: themeRow?.key ?? null,
    authors: credited.authors,
    writers: credited.writers,
    illustrators: credited.illustrators,
    finishedOn: bookRow.updatedAt,
    usedAiHelpers: aiUse.polished.size > 0 || shown.some((p) => p !== null && p.ai && !p.aiMade),
    wordsDraftedByAi: aiUse.drafted.size > 0,
    aiMadePictures: pages.some((p, i) => shown[i]?.aiMade === true && layoutHasPicture(p.layout)),
    originalArt,
  };
}

export interface RenderedPdfs {
  /** The interior: every printed page, trim plus bleed. Passed preflight. */
  readonly interior: Uint8Array;
  /** The one-piece cover: back, spine, front. Passed preflight. */
  readonly cover: Uint8Array;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * Store a job's two PDFs (after preflight) and mark it `rendered`. The rows
 * are written first as `pending` assets, then the objects, then one batch
 * that points the job at them and marks them `ready`, re-checking the render
 * gate and that the job is still `rendering`. If that refuses (a flag or hold
 * landed while rendering), the new files are deleted again and
 * `PrintRenderBlockedError` is thrown. Files of an earlier render of the same
 * job are deleted in the same batch.
 */
export async function savePrintRender(
  ctx: AccessContext,
  bucket: MediaBucket,
  printJobId: string,
  pdfs: RenderedPdfs,
  options: PrintRenderOptions = {},
): Promise<void> {
  const job = await authorizeJob(ctx, printJobId);
  if (doneStatuses.some((s) => s === job.status)) return;
  if (job.status !== "rendering") throw new PrintRenderBlockedError("job_closed");
  const pictures = await picturesFor(job, options);

  const [bookRow] = await ctx.db.select({ familyId: book.familyId }).from(book).where(eq(book.id, job.bookId));
  if (!bookRow) throw new PrintRenderBlockedError("book_missing");
  const files = [
    { id: crypto.randomUUID(), key: newMediaKey("print_pdf"), bytes: pdfs.interior },
    { id: crypto.randomUUID(), key: newMediaKey("print_pdf"), bytes: pdfs.cover },
  ] as const;
  const [interior, coverFile] = files;
  await ctx.db.insert(asset).values(
    files.map((f) => ({
      id: f.id,
      familyId: bookRow.familyId,
      bookId: job.bookId,
      kind: "print_pdf" as const,
      status: "pending" as const,
      r2Key: f.key,
      contentType: "application/pdf",
      byteSize: f.bytes.byteLength,
    })),
  );
  const newIds = files.map((f) => f.id);
  const discard = async (): Promise<void> => {
    const requestId = crypto.randomUUID();
    // Queue the keys we wrote, not the asset rows' keys: a deletion (a child's, say) may already have
    // removed the rows, and purged their keys, before our uploads created the objects. The rows go
    // unless the family is on legal hold; purgeQueuedMedia leaves a held family's objects queued.
    const mine = sql`asset.id IN (${sql.join(newIds.map((id) => sql`${id}`), sql`, `)}) AND ${notOnLegalHold(bookRow.familyId)}`;
    const queued = new Date();
    await ctx.db.batch([
      ctx.db
        .insert(mediaDeletion)
        .values(files.map((f) => ({ r2Key: f.key, requestId, requestedAt: queued, familyId: bookRow.familyId })))
        .onConflictDoNothing({ target: mediaDeletion.r2Key }),
      ctx.db.delete(asset).where(mine),
    ]);
    await purgeQueuedMedia(ctx.db, bucket, requestId);
  };

  try {
    for (const f of files) {
      await bucket.put(f.key, toArrayBuffer(f.bytes), { httpMetadata: { contentType: "application/pdf" }, onlyIf: { etagDoesNotMatch: "*" } });
    }
  } catch (error) {
    await discard();
    throw error;
  }

  const now = new Date();
  // The earlier render's files: queued and deleted only if the job really moves to the new ones.
  const previous = sql`asset.kind = 'print_pdf' AND asset.id IN (SELECT pdf_asset_id FROM print_job WHERE id = ${printJobId} UNION SELECT cover_pdf_asset_id FROM print_job WHERE id = ${printJobId})
    AND asset.id NOT IN (${sql.join(newIds.map((id) => sql`${id}`), sql`, `)})`;
  const stillRendering = and(eq(printJob.id, printJobId), eq(printJob.status, "rendering"), renderGate(job.bookId, pictures));
  const requestId = crypto.randomUUID();
  const [, , moved] = await ctx.db.batch([
    queueAssetMedia(ctx.db, requestId, sql`${previous} AND EXISTS (SELECT 1 FROM print_job WHERE ${stillRendering})`),
    ctx.db.delete(asset).where(sql`${previous} AND EXISTS (SELECT 1 FROM print_job WHERE ${stillRendering})`),
    ctx.db
      .update(printJob)
      .set({ status: "rendered", pdfAssetId: interior.id, coverPdfAssetId: coverFile.id, renderedAt: now, updatedAt: now })
      .where(stillRendering)
      .returning({ id: printJob.id }),
    ctx.db
      .update(asset)
      .set({ status: "ready" })
      .where(and(inArray(asset.id, newIds), sql`EXISTS (SELECT 1 FROM print_job WHERE id = ${printJobId} AND pdf_asset_id = ${interior.id})`)),
  ]);
  await purgeQueuedMedia(ctx.db, bucket, requestId);
  if (moved.length === 0) {
    await discard();
    const current = await loadJob(ctx, printJobId);
    if (current && current.status !== "rendering") throw new PrintRenderBlockedError("job_closed");
    throw new PrintRenderBlockedError(await blockReason(ctx, job.bookId, pictures));
  }
}

/**
 * Preflight refused the rendered files (SS-97): mark the job
 * `preflight_failed`, so staff see it in the print-QA queue. Nothing is
 * stored. A later render may try again from this status.
 */
export async function recordPrintPreflightFailure(ctx: AccessContext, printJobId: string): Promise<void> {
  await authorizeJob(ctx, printJobId);
  await ctx.db
    .update(printJob)
    .set({ status: "preflight_failed", updatedAt: new Date() })
    .where(and(eq(printJob.id, printJobId), eq(printJob.status, "rendering")));
}
