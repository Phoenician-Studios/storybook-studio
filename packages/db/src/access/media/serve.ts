import { and, eq, inArray } from "drizzle-orm";
import { asset, mediaDeletion } from "../../schema";
import type { Database } from "../db";
import { loadFamilyScope } from "../loaders";
import { shareLinkWorks } from "../shareGate";
import { clock, type MediaContext } from "./context";
import { displayableModerationStatuses } from "./moderation";
import { purgeQueuedMedia } from "./purge";
import { importSigningKey, verifyToken } from "./tokens";

// Redeeming signed URLs (SS-32). The app's media route passes the token from
// the URL here. The token is the credential: it was issued by ./issue.ts only
// after authorize() allowed the read or upload, and it names exactly one
// object, one operation and an expiry minutes away. On top of the signature,
// each request re-checks the asset row, so a deleted asset stops being served
// at once and an upload is accepted only once.

/** Every refusal looks the same to the client (a 404); `reason` is for logs and tests. */
export type MediaRefusal =
  | { readonly ok: false; readonly status: 404; readonly reason: string }
  | { readonly ok: false; readonly status: 413 | 415; readonly reason: string };

export type MediaDownload =
  | { readonly ok: true; readonly body: ReadableStream; readonly contentType: string; readonly size: number }
  | MediaRefusal;

export type MediaUpload = { readonly ok: true; readonly assetId: string } | MediaRefusal;

const notFound = (reason: string): MediaRefusal => ({ ok: false, status: 404, reason });

/**
 * Stream the object a `get` token names, if the token is valid, the asset
 * still exists and image moderation lets it be shown (SS-107: re-checked on
 * every request, so an image blocked after its URL was issued stops being
 * served at once). Only a staff review grant serves a hidden image. A picture
 * in a shared copy (SS-103) is served only while its share link still works.
 */
export async function readSignedMedia(db: Database, media: MediaContext, token: string): Promise<MediaDownload> {
  const key = await importSigningKey(media.signingSecret);
  const verified = await verifyToken(key, token, clock(media));
  if (!verified.ok) return notFound(verified.reason);
  const { grant } = verified;
  if (grant.op !== "get") return notFound("wrong_operation");

  const [row] = await db
    .select({ contentType: asset.contentType })
    .from(asset)
    .where(
      and(
        eq(asset.id, grant.aid),
        eq(asset.r2Key, grant.key),
        eq(asset.status, "ready"),
        grant.rv === true ? undefined : inArray(asset.moderationStatus, [...displayableModerationStatuses]),
        // SS-103: a picture in a shared copy, only while its share link works.
        grant.sl === undefined ? undefined : shareLinkWorks(grant.sl, asset.bookId, clock(media)),
      ),
    );
  if (!row) return notFound("asset_gone");

  const object = await media.bucket.get(grant.key);
  if (object === null) return notFound("object_missing");
  return {
    ok: true,
    body: object.body,
    contentType: object.httpMetadata?.contentType ?? row.contentType,
    size: object.size,
  };
}

export interface UploadBody {
  readonly contentType: string | null;
  readonly contentLength: number | null;
  readonly body: ReadableStream<Uint8Array> | null;
}

/**
 * Store the bytes for a `put` token. The content type must match the one
 * the token was issued for and the body may not exceed the declared size.
 * The family must still have verifiable parental consent on record: it is
 * checked again here, not only when the URL was issued. The asset must still
 * be `pending` and its object must not exist yet, so each upload URL works
 * once, even when two requests race.
 */
export async function writeSignedMedia(db: Database, media: MediaContext, token: string, upload: UploadBody): Promise<MediaUpload> {
  const key = await importSigningKey(media.signingSecret);
  const verified = await verifyToken(key, token, clock(media));
  if (!verified.ok) return notFound(verified.reason);
  const { grant } = verified;
  if (grant.op !== "put") return notFound("wrong_operation");

  const [row] = await db
    .select({ familyId: asset.familyId })
    .from(asset)
    .where(and(eq(asset.id, grant.aid), eq(asset.r2Key, grant.key), eq(asset.status, "pending")));
  if (!row) return notFound("asset_not_pending");

  const family = await loadFamilyScope(db, row.familyId);
  if (!family.consents.has("vpc")) return notFound("consent_required");

  if (upload.contentType === null || upload.contentType.split(";")[0]?.trim().toLowerCase() !== grant.ct) {
    return { ok: false, status: 415, reason: "content_type_mismatch" };
  }
  if (upload.contentLength !== null && upload.contentLength > grant.max) {
    return { ok: false, status: 413, reason: "too_large" };
  }

  const bytes = await readAtMost(upload.body, grant.max);
  if (bytes === null) return { ok: false, status: 413, reason: "too_large" };
  if (bytes.byteLength === 0) return { ok: false, status: 415, reason: "empty_body" };

  // Two requests can redeem the same token at once and both see `pending`.
  // The conditional write lets exactly one of them create the object; the
  // other gets null and is refused, so a stored object is never overwritten.
  const stored = await media.bucket.put(grant.key, bytes, {
    httpMetadata: { contentType: grant.ct },
    onlyIf: { etagDoesNotMatch: "*" },
  });
  if (stored === null) return notFound("already_uploaded");

  const updated = await db
    .update(asset)
    .set({ status: "ready", byteSize: bytes.byteLength })
    .where(and(eq(asset.id, grant.aid), eq(asset.status, "pending")))
    .returning({ id: asset.id });
  if (updated.length === 0) {
    // The row was deleted while the bytes were in flight (a parent deleted the
    // child or the book, SS-66). Its deletion already purged the key, so this
    // object would be left behind with no row: queue it and delete it now, and
    // the nightly retention sweep finishes the job if R2 fails here. (Only this
    // request can have written the object: the put above is conditional.)
    const requestId = crypto.randomUUID();
    await db.insert(mediaDeletion).values({ r2Key: grant.key, requestId, familyId: row.familyId }).onConflictDoNothing({ target: mediaDeletion.r2Key });
    await purgeQueuedMedia(db, media.bucket, requestId);
    return notFound("asset_not_pending");
  }
  return { ok: true, assetId: grant.aid };
}

/** Read a body into memory, giving up (null) as soon as it passes `limit` bytes. */
async function readAtMost(body: ReadableStream<Uint8Array> | null, limit: number): Promise<ArrayBuffer | null> {
  if (body === null) return new ArrayBuffer(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}
