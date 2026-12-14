import { and, eq, gt, isNull } from "drizzle-orm";
import { dataExport } from "../../schema";
import { authorize } from "../authorize";
import type { AccessContext } from "../context";
import { loadFamilyScope } from "../loaders";
import { clock, type MediaContext } from "../media/context";
import { importSigningKey, verifyToken } from "../media/tokens";
import { finishDataExport } from "./store";

// Downloading a ZIP (SS-166) through its signed URL. The token is a
// short-lived capability for one ZIP; on top of it the download needs the
// family's signed-in parent with the grown-up PIN (`childData.export`), so a
// link that leaks is useless without the session. Once every byte has been
// sent, the ZIP is deleted (./store.ts), so each link works for one download.

export type DataExportDownload =
  | { readonly ok: true; readonly body: ReadableStream<Uint8Array>; readonly size: number; readonly filename: string }
  | { readonly ok: false; readonly status: 404; readonly reason: string };

const notFound = (reason: string): DataExportDownload => ({ ok: false, status: 404, reason });

/**
 * Stream the ZIP an `export` token names. Refuses (404) a bad, expired or
 * reused token, and a ZIP that is gone, downloaded or past its 24 hours.
 * Throws AccessDeniedError when the actor may not export that family's data
 * (another family, no grown-up PIN, kid mode). The ZIP is deleted once the
 * stream has passed on exactly its size; a download cut short leaves it for
 * another try, until the nightly retention rule.
 */
export async function readDataExport(ctx: AccessContext, media: MediaContext, token: string): Promise<DataExportDownload> {
  const key = await importSigningKey(media.signingSecret);
  const now = clock(media);
  const verified = await verifyToken(key, token, now);
  if (!verified.ok) return notFound(verified.reason);
  const { grant } = verified;
  if (grant.op !== "export") return notFound("wrong_operation");

  const [owner] = await ctx.db.select({ familyId: dataExport.familyId }).from(dataExport).where(and(eq(dataExport.id, grant.eid), eq(dataExport.r2Key, grant.key)));
  const resource = owner ? ({ type: "family", family: await loadFamilyScope(ctx.db, owner.familyId) } as const) : null;
  // A missing ZIP is "not found" (logged as a denial too, so a probe looks the same as someone else's).
  await authorize(ctx, "childData.export", resource, { type: "data_export", id: grant.eid });

  const [row] = await ctx.db
    .select({ id: dataExport.id, familyId: dataExport.familyId, r2Key: dataExport.r2Key, byteSize: dataExport.byteSize, createdAt: dataExport.createdAt })
    .from(dataExport)
    .where(and(eq(dataExport.id, grant.eid), eq(dataExport.r2Key, grant.key), isNull(dataExport.downloadedAt), gt(dataExport.expiresAt, new Date(now))));
  if (!row) return notFound("export_gone");

  const object = await media.bucket.get(row.r2Key);
  if (object === null) return notFound("object_missing");
  if (object.size !== row.byteSize) return notFound("size_mismatch");

  const bucket = media.bucket;
  let sent = 0;
  const counting = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      sent += chunk.byteLength;
      controller.enqueue(chunk);
    },
    async flush() {
      // Every byte went out: this copy has done its job.
      if (sent === row.byteSize) await finishDataExport(ctx.db, bucket, row, clock(media));
    },
  });
  return {
    ok: true,
    body: (object.body as ReadableStream<Uint8Array>).pipeThrough(counting),
    size: row.byteSize,
    filename: `storybook-studio-children-${row.createdAt.toISOString().slice(0, 10)}.zip`,
  };
}
