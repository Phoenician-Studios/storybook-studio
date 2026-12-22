import { eq } from "drizzle-orm";
import { asset } from "../../schema";
import { authorize } from "../authorize";
import type { AccessContext } from "../context";
import { InvalidInputError } from "../errors";
import { loadAssetResource, loadBookResource } from "../loaders";
import { clock, type MediaContext } from "./context";
import { newMediaKey, type AssetKind } from "./keys";
import { moderationAllowsDisplay } from "./moderation";
import { importSigningKey, signedUrlTtlMs, signGrant } from "./tokens";

// Issuing signed URLs (SS-32). These are the only functions that mint media
// tokens, and each one calls authorize() first: asset.read for a download,
// asset.upload (which requires verifiable parental consent) for an upload.

/** Where the Worker serves signed media. The app route is app/media/[token]/route.ts. */
export const mediaPathPrefix = "/media/";

export interface SignedUrl {
  /** Same-origin path; the token in it is the only credential. */
  readonly url: string;
  readonly expiresAt: Date;
}

/** Kinds a person may upload from the browser. Narration, snapshots and print PDFs are written by server jobs. */
export const uploadableKinds = ["drawing", "upload"] as const satisfies readonly AssetKind[];
export type UploadableKind = (typeof uploadableKinds)[number];

/** Image types accepted from the browser. No SVG: it can carry script. */
export const uploadContentTypes = ["image/png", "image/jpeg", "image/webp"] as const;

/** Largest upload accepted, in bytes. */
export const maxUploadBytes = 15 * 1024 * 1024;

/** How long an unprocessed raw upload may live (also the R2 lifecycle rule on `raw/`). */
export const rawUploadTtlMs = 24 * 60 * 60 * 1000;

export interface NewUpload {
  readonly kind: UploadableKind;
  readonly contentType: string;
  readonly byteSize: number;
}

export interface UploadTicket extends SignedUrl {
  readonly assetId: string;
}

/**
 * A short-lived URL to download one asset. Allowed only if the actor may
 * read the asset (asset.read), only once its bytes have been uploaded, and
 * only while image moderation lets it be shown (SS-107: never a `held` or
 * `blocked` image; staff use `issueReviewPictureUrl`).
 */
export async function issueAssetDownloadUrl(ctx: AccessContext, media: MediaContext, assetId: string): Promise<SignedUrl> {
  const resource = await loadAssetResource(ctx.db, assetId);
  await authorize(ctx, "asset.read", resource, { type: "asset", id: assetId });

  const [row] = await ctx.db
    .select({ key: asset.r2Key, status: asset.status, moderation: asset.moderationStatus })
    .from(asset)
    .where(eq(asset.id, assetId));
  if (!row) throw new Error("Asset disappeared after authorization");
  if (row.status !== "ready" || !moderationAllowsDisplay(row.moderation)) throw new InvalidInputError("asset");

  const key = await importSigningKey(media.signingSecret);
  const exp = clock(media) + signedUrlTtlMs;
  const token = await signGrant(key, { op: "get", aid: assetId, key: row.key, exp });
  return { url: `${mediaPathPrefix}${token}`, expiresAt: new Date(exp) };
}

/**
 * Register a new asset on a book and return a short-lived URL to PUT its
 * bytes to. Allowed only if the actor may upload to the book (asset.upload:
 * the family has verifiable parental consent on record, and the actor can
 * contribute to the book). The asset stays `pending` until the bytes arrive.
 */
export async function createAssetUpload(
  ctx: AccessContext,
  media: MediaContext,
  bookId: string,
  input: NewUpload,
): Promise<UploadTicket> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "asset.upload", resource, { type: "book", id: bookId });
  if (resource === null) throw new Error("Book disappeared after authorization");

  if (!(uploadableKinds as readonly string[]).includes(input.kind)) throw new InvalidInputError("kind");
  if (!(uploadContentTypes as readonly string[]).includes(input.contentType)) throw new InvalidInputError("contentType");
  if (!Number.isInteger(input.byteSize) || input.byteSize <= 0 || input.byteSize > maxUploadBytes) {
    throw new InvalidInputError("byteSize");
  }

  const creator =
    ctx.actor.kind === "parent"
      ? { createdByParentUserId: ctx.actor.parentUserId }
      : ctx.actor.kind === "child"
        ? { createdByChildProfileId: ctx.actor.childProfileId }
        : null;
  if (creator === null) throw new Error("Policy allowed asset.upload for a non-family actor");

  // Check the secret before writing the row, so a misconfigured Worker leaves nothing behind.
  const signingKey = await importSigningKey(media.signingSecret);
  const now = clock(media);
  const assetId = crypto.randomUUID();
  const r2Key = newMediaKey(input.kind);

  await ctx.db.insert(asset).values({
    id: assetId,
    familyId: resource.family.familyId,
    bookId,
    kind: input.kind,
    status: "pending",
    r2Key,
    contentType: input.contentType,
    byteSize: input.byteSize,
    deleteAfter: input.kind === "upload" ? new Date(now + rawUploadTtlMs) : null,
    // SS-107: an upload (a photo of a paper drawing) is hidden until image
    // moderation passes it. A canvas drawing starts `unchecked`.
    moderationStatus: input.kind === "upload" ? "held" : "unchecked",
    ...creator,
  });

  const exp = now + signedUrlTtlMs;
  const token = await signGrant(signingKey, {
    op: "put",
    aid: assetId,
    key: r2Key,
    exp,
    ct: input.contentType,
    max: input.byteSize,
  });
  return { assetId, url: `${mediaPathPrefix}${token}`, expiresAt: new Date(exp) };
}

/**
 * Sign a 5-minute download URL for a ready asset whose read the caller has
 * already authorized (the character library lists every picture after
 * `character.list`, SS-75). Internal to the data-access modules.
 */
export async function signAssetDownload(media: MediaContext, assetId: string, r2Key: string): Promise<SignedUrl> {
  const key = await importSigningKey(media.signingSecret);
  const exp = clock(media) + signedUrlTtlMs;
  const token = await signGrant(key, { op: "get", aid: assetId, key: r2Key, exp });
  return { url: `${mediaPathPrefix}${token}`, expiresAt: new Date(exp) };
}

/**
 * Sign a 5-minute download URL for a picture in a shared copy (SS-103). The
 * token names the share link, and serving re-checks it on every request, so
 * turning the link off stops its pictures at once. Internal: only
 * `readSharedBook` calls it, after `book.viewShared`.
 */
export async function signSharedAssetDownload(media: MediaContext, shareLinkId: string, assetId: string, r2Key: string): Promise<SignedUrl> {
  const key = await importSigningKey(media.signingSecret);
  const exp = clock(media) + signedUrlTtlMs;
  const token = await signGrant(key, { op: "get", aid: assetId, key: r2Key, exp, sl: shareLinkId });
  return { url: `${mediaPathPrefix}${token}`, expiresAt: new Date(exp) };
}

/**
 * Sign a 5-minute download URL for staff review (SS-110, SS-107): it serves
 * the image whatever its moderation state, so a reviewer can see a `held` or
 * `blocked` one. Internal: only `issueReviewPictureUrl` calls it, after
 * `staffReview.viewContext` and its audit row.
 */
export async function signReviewAssetDownload(media: MediaContext, assetId: string, r2Key: string): Promise<SignedUrl> {
  const key = await importSigningKey(media.signingSecret);
  const exp = clock(media) + signedUrlTtlMs;
  const token = await signGrant(key, { op: "get", aid: assetId, key: r2Key, exp, rv: true });
  return { url: `${mediaPathPrefix}${token}`, expiresAt: new Date(exp) };
}

/**
 * Sign a 5-minute upload URL for a `pending` asset the caller has just
 * created after authorizing it (a character's picture, SS-75). PNG only.
 * Internal to the data-access modules.
 */
export async function signAssetUpload(media: MediaContext, assetId: string, r2Key: string, contentType: string, byteSize: number): Promise<SignedUrl> {
  const key = await importSigningKey(media.signingSecret);
  const exp = clock(media) + signedUrlTtlMs;
  const token = await signGrant(key, { op: "put", aid: assetId, key: r2Key, exp, ct: contentType, max: byteSize });
  return { url: `${mediaPathPrefix}${token}`, expiresAt: new Date(exp) };
}
