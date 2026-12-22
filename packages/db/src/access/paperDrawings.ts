import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { can, type PersonRef } from "@storybook-studio/policy";
import { asset, childProfile, contributor, paperDrawing } from "../schema";
import { authorize } from "./authorize";
import { DeletionOnHoldError, isOnLegalHold, notOnLegalHold } from "./childDeletion";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadAssetResource, loadBookResource, loadPageResource } from "./loaders";
import { clock, type MediaBucket, type MediaContext } from "./media/context";
import { stripImageMetadata, UnreadableImageError, type Orientation } from "./media/imageMetadata";
import { maxUploadBytes, rawUploadTtlMs, signAssetDownload, signAssetUpload, uploadContentTypes } from "./media/issue";
import { newMediaKey } from "./media/keys";
import { moderationAllowsDisplay } from "./media/moderation";
import { purgeQueuedMedia, queueAssetMedia } from "./media/purge";
import { importSigningKey } from "./media/tokens";

// Photos and scans of paper drawings (SS-74, product plan §3.3: "photo or
// scan → automatic crop, background clean-up, color boost and de-skew, so
// kids can still draw on paper"). Photos of paper drawings are personal
// information (Legal Workplan §1 item 5).
//
// 1. `createPaperDrawingUpload`: `page.illustrate` on the page and
//    `asset.upload` on its book (verifiable parental consent first). Registers
//    the raw upload (kind `upload`, under `raw/`, `held`, deleted within 24
//    hours) and returns a 5-minute signed PUT URL. Consent is checked again
//    when the bytes arrive (serve.ts).
// 2. `processPaperDrawing`: the uploader only. Reads the raw bytes, removes
//    every metadata block (EXIF with GPS location, XMP, comments, ICC) before
//    anything else sees them, then hands them to the processor the boundary
//    passes in (apps/web: Cloudflare Images plus our own de-skew; never face
//    detection). Stores the kept original (upright, no metadata) and the
//    cleaned-up picture as `held` book drawings, and deletes the raw upload in
//    the same batch. Clean-up runs only while the drawing's child's AI level
//    is Light or Full (the parent was told "Light: paper-drawing clean-up");
//    at Off only the original is kept. Nothing is sent to an AI vendor.
// 3. The boundary then runs image moderation on both (SS-107). Until they
//    pass, they are never shown, served or placed on a page.
// 4. `listPaperDrawings` (`book.read`): signed URLs only for files moderation
//    lets through. `deletePaperDrawing` (`asset.delete` on the original): the
//    family's parent or whoever uploaded it; refused on legal hold.

/**
 * Photo upload is off for the book's family (no clean-up service bound, or
 * the `paper-drawing-upload` flag off). The boundary says "not open yet".
 */
export class PaperDrawingUploadsOffError extends Error {
  constructor() {
    super("paper_drawing_uploads_off");
    this.name = "PaperDrawingUploadsOffError";
  }
}

/** Whether photo upload is open for a family: the boundary's flag and binding check. */
export type PaperDrawingUploadGate = (familyId: string) => Promise<boolean>;

/** The processor for a family, or null while photo upload is off for it. */
export type PaperDrawingProcessorFor = (familyId: string) => Promise<PaperDrawingProcessor | null>;

/** Most paper drawings one book keeps (each up to two kept files). */
export const maxPaperDrawingsPerBook = 30;

/** Largest photo accepted, in bytes (the media upload limit). */
export const maxPaperDrawingBytes = maxUploadBytes;

/** Largest file the processor may hand back. */
const maxProcessedBytes = maxUploadBytes;

/** The file types the processor may return. */
const processedTypes: ReadonlySet<string> = new Set(uploadContentTypes);

export interface PaperDrawingUploadTicket {
  readonly paperDrawingId: string;
  readonly url: string;
  readonly expiresAt: Date;
}

/** One image, as bytes and a content type. */
export interface ImageBytes {
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

/**
 * Turns a metadata-free photo into the kept original (upright) and, when
 * asked, the cleaned-up picture. Structural, so this package doesn't depend
 * on the app; apps/web `paperDrawingProcessorFor` fits it.
 */
export interface PaperDrawingProcessor {
  process(
    photo: ImageBytes & { readonly orientation: Orientation },
    options: { readonly cleanUp: boolean },
  ): Promise<{ readonly original: ImageBytes; readonly cleaned: ImageBytes | null }>;
}

export interface PaperDrawingPicture {
  /** A 5-minute signed URL, or null while moderation hasn't passed it. */
  readonly url: string | null;
  /** Hidden until it passes image moderation (held), or blocked. */
  readonly hidden: boolean;
}

/** What processing returns: the view, and the kept files' asset IDs for image moderation (SS-107). */
export interface ProcessedPaperDrawing {
  readonly view: PaperDrawingView;
  readonly storedAssetIds: readonly string[];
}

export interface PaperDrawingView {
  readonly id: string;
  readonly original: PaperDrawingPicture;
  /** Null when clean-up didn't run (AI level Off). */
  readonly cleaned: PaperDrawingPicture | null;
  readonly canRemove: boolean;
  readonly uploadedAt: Date;
  /**
   * Its pictures still `held` that this actor may send to image moderation
   * (`asset.moderate`: the uploader or the family's parent), so a check that
   * couldn't run before can run again. Asset IDs: for the server only, never
   * sent to the client.
   */
  readonly awaitingModeration: readonly string[];
}

function validId(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) throw new InvalidInputError(field);
  return value;
}

/**
 * Register a photo of a paper drawing for this page's book and return a
 * short-lived URL to PUT its bytes to. Needs `page.illustrate` (whoever may
 * change the page's picture) and `asset.upload` on the book (VPC). At most
 * `maxPaperDrawingsPerBook` per book, checked in SQL.
 */
export async function createPaperDrawingUpload(
  ctx: AccessContext,
  media: MediaContext,
  pageId: string,
  input: { readonly contentType: string; readonly byteSize: number },
  uploadsOpen: PaperDrawingUploadGate,
): Promise<PaperDrawingUploadTicket> {
  validId(pageId, "pageId");
  const pageResource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.illustrate", pageResource, { type: "page", id: pageId });
  if (pageResource === null) throw new Error("authorize() lets a missing page through");
  const bookResource = pageResource.book;
  const { bookId } = bookResource;
  await authorize(ctx, "asset.upload", bookResource, { type: "book", id: bookId });

  if (!(uploadContentTypes as readonly string[]).includes(input.contentType)) throw new InvalidInputError("contentType");
  if (!Number.isInteger(input.byteSize) || input.byteSize <= 0 || input.byteSize > maxPaperDrawingBytes) throw new InvalidInputError("byteSize");
  // The flag is the book's family's (code-review, PR #88): an invited co-author from a family where
  // upload is on can't upload into a family where it is off.
  if (!(await uploadsOpen(bookResource.family.familyId))) throw new PaperDrawingUploadsOffError();

  const creator =
    ctx.actor.kind === "parent"
      ? { parent: ctx.actor.parentUserId, child: null }
      : ctx.actor.kind === "child"
        ? { parent: null, child: ctx.actor.childProfileId }
        : null;
  if (creator === null) throw new Error("Policy allowed asset.upload for a non-family actor");

  // Whose drawing it is: the child uploading it, else the child credited with the page's picture.
  let childProfileId: string | null = creator.child;
  if (childProfileId === null) {
    const [illustrator] = await ctx.db
      .select({ childProfileId: contributor.childProfileId })
      .from(contributor)
      .where(sql`${contributor.id} = (SELECT illustrator_contributor_id FROM page WHERE id = ${pageId})`);
    childProfileId = illustrator?.childProfileId ?? null;
  }

  // Check the secret before writing the rows, so a misconfigured Worker leaves nothing behind.
  await importSigningKey(media.signingSecret);
  const familyId = bookResource.family.familyId;
  const assetId = crypto.randomUUID();
  const paperDrawingId = crypto.randomUUID();
  const r2Key = newMediaKey("upload");
  const now = clock(media);

  const underLimit = sql`(SELECT count(*) FROM paper_drawing WHERE book_id = ${bookId}) < ${maxPaperDrawingsPerBook}`;
  // insert().select() lists every column in schema order (schema/book.ts, schema/paperDrawing.ts).
  const [inserted] = await ctx.db.batch([
    ctx.db
      .insert(asset)
      .select(
        sql`SELECT ${assetId}, ${familyId}, ${bookId}, 'upload', 'pending', ${r2Key}, ${input.contentType}, ${input.byteSize},
          ${creator.parent}, ${creator.child}, ${now + rawUploadTtlMs}, ${now}, 'held', NULL, NULL
          WHERE ${underLimit}`,
      )
      .returning({ id: asset.id }),
    ctx.db
      .insert(paperDrawing)
      .select(
        sql`SELECT ${paperDrawingId}, ${familyId}, ${bookId}, ${assetId}, NULL, NULL, ${childProfileId}, ${now}, NULL
          WHERE EXISTS (SELECT 1 FROM asset WHERE id = ${assetId})`,
      ),
  ]);
  if (inserted.length === 0) throw new InvalidInputError("limit");

  const signed = await signAssetUpload(media, assetId, r2Key, input.contentType, input.byteSize);
  return { paperDrawingId, url: signed.url, expiresAt: signed.expiresAt };
}

/**
 * Whether this person may upload a photo on this page now: `page.illustrate`
 * and `asset.upload` on its book (VPC), and photo upload open for the
 * book's family. For the editor's "Photo of paper" button; the upload
 * checks it all again.
 */
export async function paperDrawingUploadOpen(ctx: AccessContext, pageId: string, uploadsOpen: PaperDrawingUploadGate): Promise<boolean> {
  validId(pageId, "pageId");
  const pageResource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.illustrate", pageResource, { type: "page", id: pageId });
  if (pageResource === null) throw new Error("authorize() lets a missing page through");
  if (!can(ctx.actor, "asset.upload", pageResource.book)) return false;
  return uploadsOpen(pageResource.book.family.familyId);
}

const levelRank = { off: 0, light: 1, full: 2 } as const;

/**
 * Whether clean-up runs: every child it concerns is at Light or Full (the
 * parent's AI level labels list "paper-drawing clean-up" under Light). As in
 * `getAiLevelForPage`, the lowest level counts, of the acting child, the
 * drawing's child and the book's child contributors (code-review, PR #88). A
 * child we can't find counts as Off. A book with no child on it is cleaned up.
 */
async function cleanUpAllowed(
  ctx: AccessContext,
  familyId: string,
  drawingChild: string | null,
  bookContributors: readonly PersonRef[],
): Promise<boolean> {
  const ids = new Set<string>();
  if (drawingChild !== null) ids.add(drawingChild);
  if (ctx.actor.kind === "child") ids.add(ctx.actor.childProfileId);
  for (const person of bookContributors) if (person.kind === "child") ids.add(person.childProfileId);
  if (ids.size === 0) return true;
  const rows = await ctx.db
    .select({ aiLevel: childProfile.aiLevel })
    .from(childProfile)
    .where(and(eq(childProfile.familyId, familyId), inArray(childProfile.id, [...ids])));
  if (rows.length !== ids.size) return false;
  return rows.every((r) => r.aiLevel in levelRank && levelRank[r.aiLevel as keyof typeof levelRank] >= levelRank.light);
}

/**
 * Process an uploaded photo: remove its metadata, keep the original upright
 * and make the cleaned-up picture, store both `held`, and delete the raw
 * upload. Only whoever uploaded it, with `asset.upload` on the book (VPC).
 * A repeat returns the drawing as it is. A photo that can't be read or
 * processed is deleted (`InvalidInputError("image")`).
 */
export async function processPaperDrawing(
  ctx: AccessContext,
  media: MediaContext,
  processorFor: PaperDrawingProcessorFor,
  paperDrawingId: string,
): Promise<ProcessedPaperDrawing> {
  validId(paperDrawingId, "paperDrawingId");
  const [row] = await ctx.db
    .select({ bookId: paperDrawing.bookId, familyId: paperDrawing.familyId, rawAssetId: paperDrawing.rawAssetId, childProfileId: paperDrawing.childProfileId })
    .from(paperDrawing)
    .where(eq(paperDrawing.id, paperDrawingId));
  const bookResource = row ? await loadBookResource(ctx.db, row.bookId) : null;
  await authorize(ctx, "asset.upload", bookResource, { type: "paperDrawing", id: paperDrawingId });
  if (!row || bookResource === null) throw new Error("authorize() lets a missing paper drawing through");

  // Claim it: one processing run per photo, and only by whoever uploaded it.
  const [raw] = row.rawAssetId
    ? await ctx.db
        .select({ key: asset.r2Key, status: asset.status, contentType: asset.contentType, parent: asset.createdByParentUserId, child: asset.createdByChildProfileId })
        .from(asset)
        .where(and(eq(asset.id, row.rawAssetId), eq(asset.kind, "upload"), eq(asset.familyId, row.familyId)))
    : [];
  const uploader: PersonRef | null =
    raw?.parent != null ? { kind: "parent", parentUserId: raw.parent } : raw?.child != null ? { kind: "child", childProfileId: raw.child } : null;
  const me: PersonRef | null =
    ctx.actor.kind === "parent" ? { kind: "parent", parentUserId: ctx.actor.parentUserId } : ctx.actor.kind === "child" ? { kind: "child", childProfileId: ctx.actor.childProfileId } : null;
  const sameUploader =
    uploader !== null &&
    me !== null &&
    ((uploader.kind === "parent" && me.kind === "parent" && uploader.parentUserId === me.parentUserId) ||
      (uploader.kind === "child" && me.kind === "child" && uploader.childProfileId === me.childProfileId));
  if (!raw || !row.rawAssetId) {
    const views = await viewsFor(ctx, media, bookResource, [paperDrawingId]);
    const done = views[0];
    // Already processed: hand back the pictures still waiting for moderation, so the boundary can retry the check.
    if (done) return { view: done, storedAssetIds: done.awaitingModeration };
    throw new InvalidInputError("paperDrawing");
  }
  if (!sameUploader) throw new InvalidInputError("paperDrawing");
  if (raw.status !== "ready") throw new InvalidInputError("notUploaded");
  // The book's family's flag and binding (code-review, PR #88). Off: the upload waits, and the
  // nightly raw-uploads rule deletes it within 24 hours.
  const processor = await processorFor(row.familyId);
  if (processor === null) throw new PaperDrawingUploadsOffError();
  const rawAssetId = row.rawAssetId;

  const now = clock(media);
  const claimed = await ctx.db
    .update(paperDrawing)
    .set({ processedAt: new Date(now) })
    .where(and(eq(paperDrawing.id, paperDrawingId), isNull(paperDrawing.processedAt), isNull(paperDrawing.originalAssetId)))
    .returning({ id: paperDrawing.id });
  if (claimed.length === 0) throw new InvalidInputError("processing");

  try {
    const object = await media.bucket.get(raw.key);
    if (object === null) throw new UnreadableImageError("missing");
    if (object.size > maxPaperDrawingBytes) throw new UnreadableImageError("too_large");
    const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
    // Metadata goes first, before the processor (or anyone) sees the photo.
    const photo = stripImageMetadata(bytes, raw.contentType);
    const cleanUp = await cleanUpAllowed(ctx, row.familyId, row.childProfileId, bookResource.contributors);
    const output = await processor.process(photo, { cleanUp });
    const original = checkedOutput(output.original);
    const cleaned = cleanUp && output.cleaned !== null ? checkedOutput(output.cleaned) : null;
    return await storeProcessed(ctx, media, {
      paperDrawingId,
      bookResource,
      rawAssetId,
      uploader: { parent: raw.parent, child: raw.child },
      original,
      cleaned,
      now,
    });
  } catch (error) {
    // The photo is deleted when it can't be processed (retention: within 24 hours of failing).
    await deleteFailedUpload(ctx, media.bucket, paperDrawingId, row.familyId, rawAssetId);
    if (error instanceof UnreadableImageError || error instanceof InvalidInputError) throw new InvalidInputError("image");
    throw error;
  }
}

/** A processor's output, with metadata removed again and checked against the limits. */
function checkedOutput(image: ImageBytes): ImageBytes {
  if (!processedTypes.has(image.contentType)) throw new UnreadableImageError("output_type");
  const stripped = stripImageMetadata(image.bytes, image.contentType);
  if (stripped.bytes.length === 0 || stripped.bytes.length > maxProcessedBytes) throw new UnreadableImageError("output_size");
  return { bytes: stripped.bytes, contentType: stripped.contentType };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

async function storeProcessed(
  ctx: AccessContext,
  media: MediaContext,
  input: {
    readonly paperDrawingId: string;
    readonly bookResource: NonNullable<Awaited<ReturnType<typeof loadBookResource>>>;
    readonly rawAssetId: string;
    readonly uploader: { readonly parent: string | null; readonly child: string | null };
    readonly original: ImageBytes;
    readonly cleaned: ImageBytes | null;
    readonly now: number;
  },
): Promise<ProcessedPaperDrawing> {
  const { bookResource, paperDrawingId, rawAssetId, now } = input;
  const familyId = bookResource.family.familyId;
  const { bookId } = bookResource;
  const files = [
    { id: crypto.randomUUID(), key: newMediaKey("drawing"), image: input.original },
    ...(input.cleaned ? [{ id: crypto.randomUUID(), key: newMediaKey("drawing"), image: input.cleaned }] : []),
  ];
  const [originalFile, cleanedFile] = files;
  if (!originalFile) throw new Error("No original to store");

  const requestId = crypto.randomUUID();
  const rawCondition = sql`asset.id = ${rawAssetId} AND asset.family_id = ${familyId} AND ${notOnLegalHold(familyId)}`;
  // Every write is inside the cleanup path (Codex, PR #88): if a later write or the batch fails,
  // the objects already written are deleted, so no untracked photo stays in R2.
  try {
    for (const f of files) {
      await media.bucket.put(f.key, toArrayBuffer(f.image.bytes), { httpMetadata: { contentType: f.image.contentType }, onlyIf: { etagDoesNotMatch: "*" } });
    }
    // Both kept files are the child's drawings, `held` until image moderation passes them (SS-107).
    // Only while the drawing is still there and unprocessed (Codex, PR #88): a deletion that
    // ran while the photo was being processed must not leave its pictures behind.
    const stillClaimed = sql`EXISTS (SELECT 1 FROM paper_drawing WHERE id = ${paperDrawingId} AND original_asset_id IS NULL)`;
    // insert().select() lists every column in schema order (schema/book.ts).
    const insertFile = (f: (typeof files)[number]) =>
      ctx.db.insert(asset).select(
        sql`SELECT ${f.id}, ${familyId}, ${bookId}, 'drawing', 'ready', ${f.key}, ${f.image.contentType}, ${f.image.bytes.length},
          ${input.uploader.parent}, ${input.uploader.child}, NULL, ${now}, 'held', NULL, NULL
          WHERE ${stillClaimed}`,
      );
    await ctx.db.batch([
      insertFile(originalFile),
      ...(cleanedFile ? [insertFile(cleanedFile)] : []),
      ctx.db
        .update(paperDrawing)
        .set({ originalAssetId: originalFile.id, cleanedAssetId: cleanedFile?.id ?? null, rawAssetId: null })
        .where(eq(paperDrawing.id, paperDrawingId)),
      // The raw upload goes now, unless the family is on legal hold: then it waits, and the
      // nightly raw-uploads rule (which skips held families) deletes it once the hold ends.
      queueAssetMedia(ctx.db, requestId, rawCondition),
      ctx.db.delete(asset).where(rawCondition),
    ]);
  } catch (error) {
    await media.bucket.delete(files.map((f) => f.key)).catch(() => undefined);
    throw error;
  }
  await purgeQueuedMedia(ctx.db, media.bucket, requestId);
  const [stored] = await ctx.db.select({ original: paperDrawing.originalAssetId }).from(paperDrawing).where(eq(paperDrawing.id, paperDrawingId));
  if (stored?.original !== originalFile.id) {
    // Deleted while it was being processed: nothing was inserted, so the new files go too.
    await media.bucket.delete(files.map((f) => f.key)).catch(() => undefined);
    throw new InvalidInputError("paperDrawing");
  }
  const [view] = await viewsFor(ctx, media, bookResource, [paperDrawingId]);
  if (!view) throw new Error("Paper drawing disappeared after processing");
  return { view, storedAssetIds: files.map((f) => f.id) };
}

/** Delete a photo that couldn't be processed: its raw upload (R2 too) and its row. Legal hold keeps the upload. */
async function deleteFailedUpload(ctx: AccessContext, bucket: MediaBucket, paperDrawingId: string, familyId: string, rawAssetId: string): Promise<void> {
  const requestId = crypto.randomUUID();
  const condition = sql`asset.id = ${rawAssetId} AND asset.family_id = ${familyId} AND ${notOnLegalHold(familyId)}`;
  await ctx.db.batch([
    queueAssetMedia(ctx.db, requestId, condition),
    ctx.db.delete(asset).where(condition),
    ctx.db.delete(paperDrawing).where(and(eq(paperDrawing.id, paperDrawingId), isNull(paperDrawing.originalAssetId), notOnLegalHold(familyId))),
  ]);
  await purgeQueuedMedia(ctx.db, bucket, requestId);
}

async function viewsFor(
  ctx: AccessContext,
  media: MediaContext,
  bookResource: NonNullable<Awaited<ReturnType<typeof loadBookResource>>>,
  only: readonly string[] | null,
): Promise<PaperDrawingView[]> {
  const rows = await ctx.db
    .select({
      id: paperDrawing.id,
      originalAssetId: paperDrawing.originalAssetId,
      cleanedAssetId: paperDrawing.cleanedAssetId,
      createdAt: paperDrawing.createdAt,
    })
    .from(paperDrawing)
    .where(
      and(
        eq(paperDrawing.bookId, bookResource.bookId),
        eq(paperDrawing.familyId, bookResource.family.familyId),
        sql`${paperDrawing.originalAssetId} IS NOT NULL`,
        only === null ? undefined : inArray(paperDrawing.id, [...only]),
      ),
    )
    .orderBy(sql`${paperDrawing.createdAt} DESC`, asc(paperDrawing.id));
  const assetIds = rows.flatMap((r) => [r.originalAssetId, r.cleanedAssetId]).filter((v): v is string => v !== null);
  const files =
    assetIds.length === 0
      ? []
      : await ctx.db
          .select({
            id: asset.id,
            key: asset.r2Key,
            status: asset.status,
            moderation: asset.moderationStatus,
            parent: asset.createdByParentUserId,
            child: asset.createdByChildProfileId,
          })
          .from(asset)
          .where(and(inArray(asset.id, assetIds), eq(asset.bookId, bookResource.bookId)));
  const byId = new Map(files.map((f) => [f.id, f]));

  const picture = async (assetId: string | null): Promise<PaperDrawingPicture | null> => {
    const file = assetId ? byId.get(assetId) : undefined;
    if (!file || file.status !== "ready") return null;
    // SS-107: a held or blocked picture never gets a URL.
    if (!moderationAllowsDisplay(file.moderation)) return { url: null, hidden: true };
    return { url: (await signAssetDownload(media, file.id, file.key)).url, hidden: false };
  };

  const views: PaperDrawingView[] = [];
  for (const row of rows) {
    const original = await picture(row.originalAssetId);
    if (original === null) continue;
    const file = row.originalAssetId ? byId.get(row.originalAssetId) : undefined;
    const createdBy: PersonRef | null =
      file?.parent != null ? { kind: "parent", parentUserId: file.parent } : file?.child != null ? { kind: "child", childProfileId: file.child } : null;
    const mayModerate = can(ctx.actor, "asset.moderate", { type: "asset", family: bookResource.family, assetId: row.originalAssetId ?? "", book: bookResource, createdBy });
    const awaitingModeration = mayModerate
      ? [row.originalAssetId, row.cleanedAssetId].filter((id): id is string => id !== null && byId.get(id)?.moderation === "held")
      : [];
    views.push({
      id: row.id,
      original,
      cleaned: await picture(row.cleanedAssetId),
      canRemove: can(ctx.actor, "asset.delete", { type: "asset", family: bookResource.family, assetId: row.originalAssetId ?? "", book: bookResource, createdBy }),
      uploadedAt: row.createdAt,
      awaitingModeration,
    });
  }
  return views;
}

/**
 * The book's processed paper drawings, newest first (`book.read`). A picture
 * gets a 5-minute signed URL only once image moderation passed it; until
 * then it shows as being checked.
 */
export async function listPaperDrawings(ctx: AccessContext, media: MediaContext, bookId: string): Promise<readonly PaperDrawingView[]> {
  validId(bookId, "bookId");
  const bookResource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", bookResource, { type: "book", id: bookId });
  if (bookResource === null) throw new Error("authorize() lets a missing book through");
  return viewsFor(ctx, media, bookResource, null);
}

/**
 * Delete a paper drawing, as `asset.delete` on its kept original: the
 * family's parent, or whoever uploaded it. Its files (original, cleaned-up
 * picture, any raw upload left) and their R2 objects go in one batch; the
 * row cascades. Pages it was placed on keep it: it is part of their pictures.
 * Refused while the family is on legal hold (`DeletionOnHoldError`), and
 * while one of its pictures has an open moderation flag
 * (`InvalidInputError("underReview")`): it stays until a reviewer decides.
 */
export async function deletePaperDrawing(ctx: AccessContext, bucket: MediaBucket, paperDrawingId: string): Promise<void> {
  validId(paperDrawingId, "paperDrawingId");
  const [row] = await ctx.db
    .select({
      familyId: paperDrawing.familyId,
      originalAssetId: paperDrawing.originalAssetId,
      cleanedAssetId: paperDrawing.cleanedAssetId,
      rawAssetId: paperDrawing.rawAssetId,
    })
    .from(paperDrawing)
    .where(eq(paperDrawing.id, paperDrawingId));
  const subject = row?.originalAssetId ?? row?.rawAssetId ?? null;
  const resource = subject ? await loadAssetResource(ctx.db, subject) : null;
  await authorize(ctx, "asset.delete", resource, { type: "paperDrawing", id: paperDrawingId });
  if (!row || resource === null) throw new Error("authorize() lets a missing paper drawing through");

  const ids = [row.originalAssetId, row.cleanedAssetId, row.rawAssetId].filter((v): v is string => v !== null);
  const requestId = crypto.randomUUID();
  // The drawing's files as they are when the batch runs (Codex, PR #88): processing may have stored
  // its pictures since the row was read; the IDs read above cover a raw upload it has let go of.
  const current = sql`SELECT original_asset_id FROM paper_drawing WHERE id = ${paperDrawingId} AND original_asset_id IS NOT NULL
    UNION SELECT cleaned_asset_id FROM paper_drawing WHERE id = ${paperDrawingId} AND cleaned_asset_id IS NOT NULL
    UNION SELECT raw_asset_id FROM paper_drawing WHERE id = ${paperDrawingId} AND raw_asset_id IS NOT NULL`;
  const files = sql`(${inArray(asset.id, ids)} OR asset.id IN (${current}))`;
  // A picture with an open moderation flag stays until a reviewer decides (code-review, PR #88), as
  // in setPageDrawing: deleting it would delete the flag, and with it the staff review (SS-107, SS-108).
  const underReview = sql`EXISTS (SELECT 1 FROM moderation_flag f WHERE f.status = 'open' AND f.family_id = ${row.familyId} AND (f.asset_id IN (${current}) OR ${inArray(sql`f.asset_id`, ids)}))`;
  const condition = sql`asset.family_id = ${row.familyId} AND ${files} AND NOT ${underReview} AND ${notOnLegalHold(row.familyId)}`;
  const [, removed] = await ctx.db.batch([
    queueAssetMedia(ctx.db, requestId, condition),
    ctx.db.delete(asset).where(condition).returning({ id: asset.id }),
    ctx.db.delete(paperDrawing).where(and(eq(paperDrawing.id, paperDrawingId), sql`NOT ${underReview}`, notOnLegalHold(row.familyId))),
  ]);
  if (removed.length === 0 && (await isOnLegalHold(ctx.db, row.familyId))) throw new DeletionOnHoldError();
  if (removed.length === 0 && ids.length > 0) {
    const [held] = await ctx.db.select({ id: paperDrawing.id }).from(paperDrawing).where(eq(paperDrawing.id, paperDrawingId));
    if (held) throw new InvalidInputError("underReview");
  }
  await purgeQueuedMedia(ctx.db, bucket, requestId);
}
