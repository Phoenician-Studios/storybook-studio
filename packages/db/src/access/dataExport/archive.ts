import { retentionPeriods } from "@storybook-studio/policy";
import { and, asc, count, eq, gt, inArray, sql } from "drizzle-orm";
import { asset, auditLog, childProfile, dataExport, mediaDeletion } from "../../schema";
import { authorize } from "../authorize";
import { childPages, notOnLegalHold } from "../childDeletion";
import { exportChildData, type ChildDataExport } from "../childData";
import type { AccessContext } from "../context";
import { loadFamilyScope } from "../loaders";
import { clock, type MediaBucket, type MediaContext } from "../media/context";
import { newExportKey } from "../media/keys";
import { purgeQueuedMedia } from "../media/purge";
import { importSigningKey, signedUrlTtlMs, signGrant } from "../media/tokens";
import { ArchiveInterruptedError, ArchiveRateLimitedError, ArchiveTooLargeError } from "./errors";
import { dataExportDeletionStatements } from "./store";
import { zipLength, zipStream, type ZipEntry } from "./zip";

// "Download everything" with the drawings and recordings (SS-166): a ZIP with
// the JSON export (SS-66) and, for each child, their drawings and recordings
// from R2. Behind the grown-up PIN (`childData.export`), open without VPC like
// the JSON, so it works during the 30 days after a withdrawal.
//
// The ZIP is built once, streamed from R2 into R2 (one object in flight,
// never the whole archive in memory), and kept for one download: the parent
// gets a signed URL that works for 5 minutes, the ZIP is deleted as soon as
// the download finishes, and the nightly retention rule deletes anything
// left after 24 hours (./store.ts). Limits keep each export within a
// Worker's memory, CPU and subrequest budget. INTERIM, pending attorney
// review: the limits and the 24 hours (retention schedule row `data_exports`).

/** Where the app serves a ZIP's signed URL: app/(parent)/settings/privacy/export/archive/[token]/route.ts. */
export const dataExportPathPrefix = "/settings/privacy/export/archive/";

/** Most drawings and recordings in one ZIP: one R2 read each, well within a request's subrequest limit. */
export const maxArchiveFiles = 300;

/** Largest ZIP, in bytes (250 MiB): about a minute of streaming, a few seconds of CPU for the CRC. */
export const maxArchiveBytes = 250 * 1024 * 1024;

/** Most ZIPs a family can make in 24 hours. Each one reads every drawing again. */
export const maxArchivesPerDay = 10;

const hourMs = 60 * 60 * 1000;

/**
 * When a ZIP expires: the posted maximum (retention schedule row
 * `data_exports`, 24 hours) less one run of the hourly clean-up, so the run
 * after expiry deletes it within the 24 hours (SS-166).
 */
export const dataExportTtlMs = (retentionPeriods.dataExportHours - retentionPeriods.dataExportSweepHours) * hourMs;

/** The rate-limit window: one day. */
const rateWindowMs = 24 * hourMs;


const extensions: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
};

/** A folder name from the nickname: letters and digits only, never empty. Numbered, so two children can't share one. */
function childFolder(position: number, nickname: string): string {
  const clean = nickname
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
  return `${position}-${clean || "child"}`;
}

/** One drawing or recording in the ZIP, as `children.json` lists it. IDs and the path only. */
export interface ArchivedFile {
  readonly childProfileId: string;
  readonly fileId: string;
  readonly kind: "drawing" | "narration";
  readonly bookId: string | null;
  /** The page it is on, if it is on one of the child's pages. */
  readonly pagePosition: number | null;
  /** Where it is in the ZIP. */
  readonly path: string;
}

/** `children.json` in the ZIP: the JSON export, plus where each file is. */
export interface ChildDataArchiveIndex extends ChildDataExport {
  readonly archive: { readonly files: readonly ArchivedFile[] };
}

interface PlannedFile extends ArchivedFile {
  readonly r2Key: string;
  readonly size: number;
}

export interface ChildDataArchive {
  readonly exportId: string;
  /** Same-origin path with the signed token; works for `signedUrlTtlMs`. */
  readonly url: string;
  readonly expiresAt: Date;
  readonly byteSize: number;
  readonly files: number;
}

const encoder = new TextEncoder();

function readMe(day: string): string {
  return [
    "Storybook Studio: your children's data",
    `Downloaded ${day}.`,
    "",
    "children.json  Each child's profile, their books with the words of their pages, story plans,",
    "               the list of their files and the record of AI help. 'archive.files' says where",
    "               each drawing and recording is in this folder.",
    "<n>-<name>/drawings    The child's drawings, as they saved them.",
    "<n>-<name>/recordings  The child's narration recordings.",
    "",
    "The PIN is not included: we only keep a scrambled code we can't read back.",
    "AI versions of drawings are not included; the child's original drawing always is.",
    "We deleted our copy of this file when your download finished.",
    "",
  ].join("\r\n");
}

/** The child's drawings and recordings: those they made, characters saved from their drawings (SS-75), and those on pages credited to them. Ready files only. */
async function childFiles(ctx: AccessContext, familyId: string, childProfileId: string) {
  const pages = childPages(familyId, childProfileId);
  return ctx.db
    .select({
      id: asset.id,
      kind: asset.kind,
      contentType: asset.contentType,
      byteSize: asset.byteSize,
      r2Key: asset.r2Key,
      bookId: asset.bookId,
      pagePosition: sql<number | null>`(SELECT p.position FROM page p WHERE p.id IN ${pages}
        AND (p.drawing_asset_id = asset.id OR p.narration_asset_id = asset.id) ORDER BY p.position LIMIT 1)`,
    })
    .from(asset)
    .where(
      and(
        eq(asset.familyId, familyId),
        eq(asset.status, "ready"),
        // The children's own drawings and recordings only: never an AI version of a drawing
        // (SS-86 stores it as a `drawing` asset, credited to the child who asked for it).
        sql`${asset.kind} IN ('drawing', 'narration')`,
        sql`${asset.id} NOT IN (SELECT asset_id FROM ai_version)`,
        // SS-74: a paper-drawing photo that image moderation blocked is never handed back (SS-107, SS-108).
        sql`NOT (${asset.moderationStatus} = 'blocked' AND ${asset.id} IN (
          SELECT original_asset_id FROM paper_drawing WHERE original_asset_id IS NOT NULL
          UNION SELECT cleaned_asset_id FROM paper_drawing WHERE cleaned_asset_id IS NOT NULL))`,
        sql`(${asset.createdByChildProfileId} = ${childProfileId}
          OR ${asset.id} IN (SELECT asset_id FROM character WHERE family_id = ${familyId} AND child_profile_id = ${childProfileId})
          OR ${asset.id} IN (SELECT original_asset_id FROM paper_drawing WHERE family_id = ${familyId} AND child_profile_id = ${childProfileId} AND original_asset_id IS NOT NULL)
          OR ${asset.id} IN (SELECT cleaned_asset_id FROM paper_drawing WHERE family_id = ${familyId} AND child_profile_id = ${childProfileId} AND cleaned_asset_id IS NOT NULL)
          OR ${asset.id} IN (SELECT drawing_asset_id FROM page WHERE id IN ${pages} AND drawing_asset_id IS NOT NULL)
          OR ${asset.id} IN (SELECT narration_asset_id FROM page WHERE id IN ${pages} AND narration_asset_id IS NOT NULL))`,
      ),
    )
    .orderBy(asc(asset.createdAt), asc(asset.id));
}

/**
 * Store the ZIP in R2 as a stream. On Workers, R2 takes a stream only with a
 * known length, which FixedLengthStream gives it (and checks). Under Node
 * (the tests, `next dev`) there is no FixedLengthStream, so the bytes are
 * collected first; the size limit above bounds that.
 */
async function storeZip(bucket: MediaBucket, key: string, body: ReadableStream<Uint8Array>, length: number): Promise<void> {
  const FixedLength = (globalThis as { FixedLengthStream?: new (length: number) => TransformStream<Uint8Array, Uint8Array> }).FixedLengthStream;
  const options = { httpMetadata: { contentType: "application/zip" }, onlyIf: { etagDoesNotMatch: "*" } } as const;
  let stored: object | null;
  if (FixedLength) {
    stored = await bucket.put(key, body.pipeThrough(new FixedLength(length)), options);
  } else {
    const bytes = new Uint8Array(await new Response(body).arrayBuffer());
    if (bytes.byteLength !== length) throw new Error("ZIP length differs from the planned length");
    stored = await bucket.put(key, bytes.buffer, options);
  }
  if (stored === null) throw new Error("A ZIP already exists under a fresh key");
}

/**
 * Make the family's ZIP and return a short-lived URL to download it. The
 * signed-in parent of the family, with the grown-up PIN (`childData.export`).
 * Writes the JSON export's `child_data.exported` audit row and a
 * `child_data.archived` one (counts only). Replaces the family's previous
 * ZIP, if any. Throws ArchiveTooLargeError (nothing stored) when the files
 * pass the limits, and ArchiveRateLimitedError after `maxArchivesPerDay`.
 */
export async function createChildDataArchive(ctx: AccessContext, media: MediaContext, familyId: string): Promise<ChildDataArchive> {
  const family = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "childData.export", { type: "family", family }, { type: "family", id: familyId });
  // Fail before any work if the Worker can't sign the download URL.
  const signingKey = await importSigningKey(media.signingSecret);
  const now = clock(media);

  const [recent] = await ctx.db
    .select({ n: count() })
    .from(auditLog)
    .where(and(eq(auditLog.familyId, familyId), eq(auditLog.action, "child_data.archived"), gt(auditLog.occurredAt, new Date(now - rateWindowMs))));
  if (Number(recent?.n ?? 0) >= maxArchivesPerDay) throw new ArchiveRateLimitedError();

  const data = await exportChildData(ctx, familyId);
  const day = data.exportedAt.slice(0, 10);
  const root = `storybook-studio-children-${day}`;
  const planned: PlannedFile[] = [];
  let skipped = 0;
  for (const [index, child] of data.children.entries()) {
    const folder = `${root}/${childFolder(index + 1, child.profile.nickname)}`;
    const counters = { drawing: 0, narration: 0 };
    for (const file of await childFiles(ctx, familyId, child.profile.id)) {
      // Every ready upload has its size; a file without one can't be streamed into a fixed-length ZIP.
      if (file.byteSize === null || file.byteSize <= 0) {
        skipped++;
        continue;
      }
      const kind = file.kind === "narration" ? "narration" : "drawing";
      counters[kind]++;
      const n = String(counters[kind]).padStart(3, "0");
      const ext = extensions[file.contentType.split(";")[0]?.trim().toLowerCase() ?? ""] ?? "bin";
      const path = kind === "drawing" ? `${folder}/drawings/drawing-${n}.${ext}` : `${folder}/recordings/recording-${n}.${ext}`;
      planned.push({
        childProfileId: child.profile.id,
        fileId: file.id,
        kind,
        bookId: file.bookId,
        pagePosition: file.pagePosition === null ? null : Number(file.pagePosition),
        path,
        r2Key: file.r2Key,
        size: file.byteSize,
      });
    }
  }

  const index: ChildDataArchiveIndex = {
    ...data,
    notes: [
      "The PIN is not included: we only keep a scrambled code we can’t read back.",
      "Each child’s drawings and recordings are in their folder; archive.files says which file is which.",
      "AI versions of drawings are not included. The child’s original drawing always is.",
      ...(skipped > 0 ? [`${skipped} file(s) could not be included. Open the book in Storybook Studio to see them.`] : []),
    ],
    archive: {
      files: planned.map((f) => ({ childProfileId: f.childProfileId, fileId: f.fileId, kind: f.kind, bookId: f.bookId, pagePosition: f.pagePosition, path: f.path })),
    },
  };
  const bucket = media.bucket;
  const entries: ZipEntry[] = [
    { name: `${root}/README.txt`, bytes: encoder.encode(readMe(day)) },
    { name: `${root}/children.json`, bytes: encoder.encode(JSON.stringify(index, null, 2)) },
    ...planned.map((file) => ({
      name: file.path,
      size: file.size,
      open: async () => (await bucket.get(file.r2Key))?.body ?? null,
    })),
  ];
  const fileBytes = planned.reduce((sum, file) => sum + file.size, 0);
  if (planned.length > maxArchiveFiles || fileBytes > maxArchiveBytes) throw new ArchiveTooLargeError();
  const length = zipLength(entries);
  if (length > maxArchiveBytes) throw new ArchiveTooLargeError();

  // One ZIP per family: the new one replaces any earlier one (not while on legal hold).
  const replaced = crypto.randomUUID();
  await ctx.db.batch(dataExportDeletionStatements(ctx.db, familyId, replaced, notOnLegalHold(familyId)));
  await purgeQueuedMedia(ctx.db, bucket, replaced);

  // The row first, so the nightly rule finds the object even if this request dies part way.
  const exportId = crypto.randomUUID();
  const r2Key = newExportKey();
  await ctx.db.insert(dataExport).values({
    id: exportId,
    familyId,
    r2Key,
    byteSize: length,
    createdAt: new Date(now),
    expiresAt: new Date(now + dataExportTtlMs),
  });
  try {
    await storeZip(bucket, r2Key, zipStream(entries, new Date(now)), length);
  } catch (error) {
    await bucket.delete(r2Key).catch(() => undefined);
    await ctx.db
      .delete(dataExport)
      .where(eq(dataExport.id, exportId))
      .catch(() => undefined);
    throw error;
  }

  // A deletion may have raced this ZIP. Two cases, checked once the object
  // exists: a deletion while the bytes were in flight removed the row (and
  // purged the key before the object existed); a deletion that finished after
  // the snapshot but before the row was written left the row, but a child in
  // the snapshot is gone. Either way the ZIP holds data that was deleted:
  // drop the row, queue the key and delete the object now (the nightly media
  // rule retries if R2 fails). A deletion after this check finds the row and
  // deletes the ZIP itself.
  const childIds = data.children.map((c) => c.profile.id);
  const [still] = await ctx.db.select({ id: dataExport.id }).from(dataExport).where(eq(dataExport.id, exportId));
  const [left] =
    childIds.length === 0
      ? [{ n: 0 }]
      : await ctx.db
          .select({ n: count() })
          .from(childProfile)
          .where(and(eq(childProfile.familyId, familyId), inArray(childProfile.id, childIds)));
  if (!still || Number(left?.n ?? 0) !== childIds.length) {
    const requestId = crypto.randomUUID();
    await ctx.db.batch([
      ctx.db.insert(mediaDeletion).values({ r2Key, requestId, familyId }).onConflictDoNothing({ target: mediaDeletion.r2Key }),
      ctx.db.delete(dataExport).where(eq(dataExport.id, exportId)),
    ]);
    await purgeQueuedMedia(ctx.db, bucket, requestId);
    throw new ArchiveInterruptedError();
  }

  await ctx.db.insert(auditLog).values({
    familyId,
    actorType: "parent",
    actorId: ctx.actor.kind === "parent" ? ctx.actor.parentUserId : null,
    action: "child_data.archived",
    resourceType: "data_export",
    resourceId: exportId,
    metadata: { children: data.children.length, files: planned.length, skipped, bytes: length },
  });

  const exp = now + signedUrlTtlMs;
  const token = await signGrant(signingKey, { op: "export", eid: exportId, key: r2Key, exp });
  return { exportId, url: `${dataExportPathPrefix}${token}`, expiresAt: new Date(exp), byteSize: length, files: planned.length };
}
