import type { PageResource } from "@storybook-studio/policy";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { aiUseLog, aiVersion, asset, magicPolishRequest, magicPolishStyles, moderationCategories, moderationFlag, page } from "../schema";
import { aiLevelOnPage, type AiLevelForPage } from "./aiAccess";
import { takeAiQuota, type AiQuotaResult } from "./aiQuota";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadPageResource } from "./loaders";
import type { MediaBucket } from "./media/context";
import { maxUploadBytes, uploadContentTypes } from "./media/issue";
import { newMediaKey } from "./media/keys";
import { displayableModerationStatuses, moderateStoredAsset, type AssetImageModerator, type AssetModerationOutcome } from "./media/moderation";

// Magic Polish requests (SS-83; product plan §3.3a). Two halves:
//
// 1. The person (a child in kid mode, or a grown-up) asks: `requestMagicPolish`
//    (`magicPolish.request`, the same people as `aiVersion.save`, VPC and
//    ai_features) records a request for the page's current original drawing.
//    The boundary then sends `{ aiRequestId }` to the ai-jobs queue. Only the
//    child's own drawing is ever the input: there is no prompt to type.
// 2. The ai-jobs queue runs it as the `ai` system actor (`magicPolish.run`
//    only, with VPC and ai_features on the page's family). Every step below
//    is authorized again on the request's page, and works for the request's
//    requester, never for anyone a message names:
//      - `startMagicPolishRun` claims it and reads the original from R2;
//      - `readMagicPolishAiLevel`, `consumeMagicPolishQuota`,
//        `recordMagicPolishUse` and `recordMagicPolishFlag` are the AI
//        client's data functions (level and scope, quota, AI-use log,
//        moderation flags), keyed to the requester;
//      - `saveMagicPolishVersion` stores a released image as a `held` AI
//        version next to the original, and `moderateMagicPolishVersion`
//        checks the stored image (SS-107), so it is shown only once it passed;
//      - `finishMagicPolishRun` marks it done or failed.
//
// The original is never changed or deleted here, and no version is ever
// chosen: the picker (SS-84) opens on "Keep my drawing".

/** The most AI versions one request makes (product plan §3.3a: 2–3). */
export const magicPolishVersionsPerRequest = 3;

/** The most times the job may try one request (the first run and the queue's retries). */
export const magicPolishMaxAttempts = 3;

export type MagicPolishStyle = (typeof magicPolishStyles)[number];

const opaqueId = z.string().min(1).max(64);

function invalid(field: string): never {
  throw new InvalidInputError(field);
}

/** The page's current original, if it is a ready drawing of the family that may be shown. */
async function currentOriginal(ctx: AccessContext, pageId: string, familyId: string): Promise<{ assetId: string; r2Key: string; contentType: string; byteSize: number | null } | null> {
  const [row] = await ctx.db
    .select({ assetId: asset.id, r2Key: asset.r2Key, contentType: asset.contentType, byteSize: asset.byteSize, kind: asset.kind, status: asset.status, moderation: asset.moderationStatus })
    .from(page)
    .innerJoin(asset, eq(asset.id, page.drawingAssetId))
    .where(and(eq(page.id, pageId), eq(asset.familyId, familyId)));
  if (!row || row.kind !== "drawing" || row.status !== "ready") return null;
  if (!(displayableModerationStatuses as readonly string[]).includes(row.moderation)) return null;
  return { assetId: row.assetId, r2Key: row.r2Key, contentType: row.contentType, byteSize: row.byteSize };
}

// ---------------------------------------------------------------- asking --

const requestSchema = z.object({ pageId: opaqueId, style: z.enum(magicPolishStyles) }).strict();

export interface MagicPolishRequestView {
  readonly requestId: string;
  readonly pageId: string;
  readonly style: MagicPolishStyle;
  readonly status: (typeof magicPolishRequest.$inferSelect)["status"];
  /** AI versions stored for it so far. They show in `listAiVersions` once moderation passed them. */
  readonly versionsSaved: number;
  readonly createdAt: Date;
}

const viewColumns = {
  requestId: magicPolishRequest.id,
  pageId: magicPolishRequest.pageId,
  style: magicPolishRequest.style,
  status: magicPolishRequest.status,
  versionsSaved: magicPolishRequest.versionsSaved,
  createdAt: magicPolishRequest.createdAt,
};

/**
 * Ask for Magic Polish on the page's picture (SS-83). Authorized as
 * `magicPolish.request`. Works from the page's current original drawing
 * only, and only while the AI level that applies on the page (the acting
 * child, the page's children and the book's) is Full. At most one open
 * request per page: asking again while one is open returns it
 * (`created: false`). The caller enqueues `requestId` when `created`.
 */
export async function requestMagicPolish(
  ctx: AccessContext,
  input: { readonly pageId: string; readonly style: MagicPolishStyle },
  now: Date = new Date(),
): Promise<{ readonly request: MagicPolishRequestView; readonly created: boolean }> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) invalid(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { pageId, style } = parsed.data;
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "magicPolish.request", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");
  if (ctx.actor.kind !== "parent" && ctx.actor.kind !== "child") invalid("actor");

  const familyId = resource.book.family.familyId;
  const actingChild = ctx.actor.kind === "child" ? ctx.actor.childProfileId : null;
  // Full only (features.ts in packages/ai). The job checks again when it runs.
  const level = await aiLevelOnPage(ctx.db, resource, actingChild);
  if (level.aiLevel !== "full") invalid("aiLevel");
  const original = await currentOriginal(ctx, pageId, familyId);
  if (original === null) invalid("drawing");

  const id = crypto.randomUUID();
  const inserted = await ctx.db
    .insert(magicPolishRequest)
    .values({
      id,
      familyId,
      bookId: resource.book.bookId,
      pageId,
      sourceAssetId: original.assetId,
      requestedByParentUserId: ctx.actor.kind === "parent" ? ctx.actor.parentUserId : null,
      requestedByChildProfileId: actingChild,
      style,
      status: "queued",
      attempts: 0,
      versionsSaved: 0,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning(viewColumns);
  if (inserted[0]) return { request: inserted[0], created: true };
  const [open] = await ctx.db
    .select(viewColumns)
    .from(magicPolishRequest)
    .where(and(eq(magicPolishRequest.pageId, pageId), inArray(magicPolishRequest.status, ["queued", "running"])));
  if (!open) throw new Error("Magic Polish request insert conflicted without an open request");
  return { request: open, created: false };
}

/**
 * Give up a request the boundary could not put on the queue (SS-83), so the
 * page isn't left with an open request nothing will run. Authorized as
 * `magicPolish.request`; only a request of this page that was never started.
 */
export async function abandonMagicPolishRequest(ctx: AccessContext, input: { readonly pageId: string; readonly requestId: string }, now: Date = new Date()): Promise<void> {
  const parsed = z.object({ pageId: opaqueId, requestId: opaqueId }).strict().safeParse(input);
  if (!parsed.success) invalid(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { pageId, requestId } = parsed.data;
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "magicPolish.request", resource, { type: "page", id: pageId });
  await ctx.db
    .update(magicPolishRequest)
    .set({ status: "failed", updatedAt: now, finishedAt: now })
    .where(and(eq(magicPolishRequest.id, requestId), eq(magicPolishRequest.pageId, pageId), eq(magicPolishRequest.status, "queued"), eq(magicPolishRequest.attempts, 0)));
}

/**
 * The page's latest Magic Polish request, for the picker (SS-84) to show
 * "making your magic…" and then the versions. Authorized as `aiVersion.read`.
 * Never says why a request failed.
 */
export async function getMagicPolishStatus(ctx: AccessContext, input: { readonly pageId: string }): Promise<MagicPolishRequestView | null> {
  const parsed = z.object({ pageId: opaqueId }).strict().safeParse(input);
  if (!parsed.success) invalid("pageId");
  const { pageId } = parsed.data;
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "aiVersion.read", resource, { type: "page", id: pageId });
  const [latest] = await ctx.db
    .select(viewColumns)
    .from(magicPolishRequest)
    .where(eq(magicPolishRequest.pageId, pageId))
    .orderBy(desc(magicPolishRequest.createdAt), desc(magicPolishRequest.id))
    .limit(1);
  return latest ?? null;
}

// --------------------------------------------------------------- running --

type RequestRow = typeof magicPolishRequest.$inferSelect;

/** Load the request and authorize `magicPolish.run` on its page. A missing request and a refused one look the same. */
async function authorizedRequest(ctx: AccessContext, requestId: unknown): Promise<{ row: RequestRow; resource: PageResource }> {
  const id = opaqueId.safeParse(requestId);
  if (!id.success) invalid("requestId");
  const [found] = await ctx.db.select({ pageId: magicPolishRequest.pageId }).from(magicPolishRequest).where(eq(magicPolishRequest.id, id.data));
  const resource = found ? await loadPageResource(ctx.db, found.pageId) : null;
  await authorize(ctx, "magicPolish.run", resource, { type: "magic_polish_request", id: id.data });
  if (resource === null) throw new Error("authorize() lets a missing page through");
  const [row] = await ctx.db.select().from(magicPolishRequest).where(eq(magicPolishRequest.id, id.data));
  if (!row || row.familyId !== resource.book.family.familyId) invalid("requestId");
  return { row, resource };
}

/** The requester as the AI client's call context sees it: the child, or null for a grown-up. */
function requesterChild(row: RequestRow): string | null {
  return row.requestedByChildProfileId;
}

export type MagicPolishRunStart =
  | {
      readonly kind: "run";
      readonly requestId: string;
      readonly style: MagicPolishStyle;
      /** Versions still to make (the request's total minus those already stored). */
      readonly versionsWanted: number;
      /** The AI call's context: from D1, never from the message. */
      readonly call: { readonly familyId: string; readonly bookId: string; readonly pageId: string; readonly childProfileId: string | null };
      /** The child's own drawing, the only input. */
      readonly original: { readonly assetId: string; readonly bytes: Uint8Array; readonly contentType: string };
    }
  /** Nothing to do: already finished, given up (too many attempts, the drawing changed), or its file is gone. */
  | { readonly kind: "skip"; readonly reason: "finished" | "attempts_used" | "drawing_changed" | "original_unreadable" };

/**
 * Claim a queued request for one run (SS-83). Authorized as
 * `magicPolish.run` on the request's page. Gives the request up (`failed`)
 * when its attempts are used or the page no longer shows the drawing it was
 * asked for. Otherwise marks it `running`, counts the attempt and returns
 * the original's bytes and the call context. Safe to repeat: a finished
 * request is skipped.
 */
export async function startMagicPolishRun(ctx: AccessContext, bucket: MediaBucket, requestId: string, now: Date = new Date()): Promise<MagicPolishRunStart> {
  const { row } = await authorizedRequest(ctx, requestId);
  if (row.status === "done" || row.status === "failed") return { kind: "skip", reason: "finished" };
  const giveUp = async (reason: "attempts_used" | "drawing_changed" | "original_unreadable"): Promise<MagicPolishRunStart> => {
    await finishRow(ctx, row.id, "failed", now);
    return { kind: "skip", reason };
  };
  if (row.attempts >= magicPolishMaxAttempts) return giveUp("attempts_used");
  const original = await currentOriginal(ctx, row.pageId, row.familyId);
  if (original === null || original.assetId !== row.sourceAssetId) return giveUp("drawing_changed");
  if (!(uploadContentTypes as readonly string[]).includes(original.contentType) || (original.byteSize !== null && original.byteSize > maxUploadBytes)) {
    return giveUp("original_unreadable");
  }
  const object = await bucket.get(original.r2Key);
  if (object === null) return giveUp("original_unreadable");
  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > maxUploadBytes) return giveUp("original_unreadable");

  const claimed = await ctx.db
    .update(magicPolishRequest)
    .set({ status: "running", attempts: sql`${magicPolishRequest.attempts} + 1`, updatedAt: now })
    .where(and(eq(magicPolishRequest.id, row.id), inArray(magicPolishRequest.status, ["queued", "running"]), eq(magicPolishRequest.attempts, row.attempts)))
    .returning({ id: magicPolishRequest.id });
  // Another delivery claimed it at the same moment: let that one run it.
  if (claimed.length === 0) return { kind: "skip", reason: "finished" };

  return {
    kind: "run",
    requestId: row.id,
    style: row.style,
    versionsWanted: Math.max(0, magicPolishVersionsPerRequest - row.versionsSaved),
    call: { familyId: row.familyId, bookId: row.bookId, pageId: row.pageId, childProfileId: requesterChild(row) },
    original: { assetId: original.assetId, bytes, contentType: original.contentType },
  };
}

/**
 * The AI level and scope for the request's AI call (the AI client's access
 * check, SS-82): the same rule as `getAiLevelForPage`, with the requester as
 * the acting child. Authorized as `magicPolish.run`.
 */
export async function readMagicPolishAiLevel(ctx: AccessContext, input: { readonly requestId: string }): Promise<AiLevelForPage> {
  const { row, resource } = await authorizedRequest(ctx, input.requestId);
  return aiLevelOnPage(ctx.db, resource, requesterChild(row));
}

/**
 * Use AI quota for the request's call (SS-34): the family's window and the
 * requesting child's. Authorized as `magicPolish.run`.
 */
export async function consumeMagicPolishQuota(ctx: AccessContext, input: { readonly requestId: string; readonly units: number }, now: Date = new Date()): Promise<AiQuotaResult> {
  const { row } = await authorizedRequest(ctx, input.requestId);
  return takeAiQuota(ctx.db, row.familyId, requesterChild(row), input.units, now);
}

const useSchema = z
  .object({
    requestId: opaqueId,
    feature: z.literal("magic_polish"),
    provider: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/),
    model: z.string().min(1).max(128).regex(/^[A-Za-z0-9._:@/-]+$/),
    occurredAt: z.date().refine((d) => !Number.isNaN(d.getTime())),
  })
  .strict();

/**
 * One AI-use log row for the request's call (SS-82: feature, page, model,
 * time, and the requester). Authorized as `magicPolish.run`. Magic Polish
 * only.
 */
export async function recordMagicPolishUse(
  ctx: AccessContext,
  input: { readonly requestId: string; readonly feature: "magic_polish"; readonly provider: string; readonly model: string; readonly occurredAt: Date },
): Promise<void> {
  const parsed = useSchema.safeParse(input);
  if (!parsed.success) invalid(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { row } = await authorizedRequest(ctx, parsed.data.requestId);
  const child = requesterChild(row);
  await ctx.db.insert(aiUseLog).values({
    familyId: row.familyId,
    bookId: row.bookId,
    pageId: row.pageId,
    actorType: child === null ? "parent" : "child",
    childProfileId: child,
    feature: "magic_polish",
    provider: parsed.data.provider,
    model: parsed.data.model,
    occurredAt: parsed.data.occurredAt,
  });
}

const flagSchema = z
  .object({
    requestId: opaqueId,
    category: z.enum(moderationCategories),
    flaggedAt: z.date().refine((d) => !Number.isNaN(d.getTime())),
  })
  .strict();

/**
 * A moderation flag on an AI image the client dropped (SS-159): source
 * `ai_output`, the category, feature, page and time, for the staff review
 * queue. Authorized as `magicPolish.run`. Never the image.
 */
export async function recordMagicPolishFlag(
  ctx: AccessContext,
  input: { readonly requestId: string; readonly category: (typeof moderationCategories)[number]; readonly flaggedAt: Date },
): Promise<void> {
  const parsed = flagSchema.safeParse(input);
  if (!parsed.success) invalid(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { row } = await authorizedRequest(ctx, parsed.data.requestId);
  await ctx.db.insert(moderationFlag).values({
    familyId: row.familyId,
    bookId: row.bookId,
    pageId: row.pageId,
    source: "ai_output",
    category: parsed.data.category,
    aiFeature: "magic_polish",
    createdAt: parsed.data.flaggedAt,
  });
}

const saveSchema = z
  .object({
    requestId: opaqueId,
    provenance: z
      .object({
        feature: z.literal("magic_polish"),
        provider: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/),
        model: z.string().min(1).max(128).regex(/^[A-Za-z0-9._:@/-]+$/),
        generatedAt: z.date().refine((d) => !Number.isNaN(d.getTime())),
      })
      .strict(),
    image: z
      .object({
        bytes: z.instanceof(ArrayBuffer).refine((b) => b.byteLength > 0 && b.byteLength <= maxUploadBytes),
        contentType: z.enum(uploadContentTypes),
      })
      .strict(),
  })
  .strict();

/**
 * Store one released Magic Polish image as an AI version of the request's
 * page (SS-86), next to the original, never chosen and `held` until
 * `moderateMagicPolishVersion` passes the stored image (SS-107). Authorized as
 * `magicPolish.run`. Refused unless the request is running, still has room,
 * the page still shows the drawing it was asked for, and the image matches
 * one of the page's AI-use log rows (so it was logged and counts). Writes
 * the image to R2 under a fresh random key, then the asset, the version and
 * the request's count in one batch; if the batch fails the object is
 * deleted again.
 */
export async function saveMagicPolishVersion(
  ctx: AccessContext,
  bucket: MediaBucket,
  input: {
    readonly requestId: string;
    readonly provenance: { readonly feature: "magic_polish"; readonly provider: string; readonly model: string; readonly generatedAt: Date };
    readonly image: { readonly bytes: ArrayBuffer; readonly contentType: (typeof uploadContentTypes)[number] };
  },
  now: Date = new Date(),
): Promise<{ readonly versionId: string; readonly assetId: string }> {
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) invalid(String(parsed.error.issues[0]?.path.join(".") ?? "input"));
  const { requestId, provenance, image } = parsed.data;
  const { row } = await authorizedRequest(ctx, requestId);
  if (row.status !== "running" || row.versionsSaved >= magicPolishVersionsPerRequest) invalid("requestId");
  const original = await currentOriginal(ctx, row.pageId, row.familyId);
  if (original === null || original.assetId !== row.sourceAssetId) invalid("sourceAssetId");

  const [logged] = await ctx.db
    .select({ id: aiUseLog.id })
    .from(aiUseLog)
    .where(
      and(
        eq(aiUseLog.pageId, row.pageId),
        eq(aiUseLog.feature, "magic_polish"),
        eq(aiUseLog.provider, provenance.provider),
        eq(aiUseLog.model, provenance.model),
        eq(aiUseLog.occurredAt, provenance.generatedAt),
      ),
    )
    .limit(1);
  if (!logged) invalid("provenance");

  const assetId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const r2Key = newMediaKey("drawing");
  const stored = await bucket.put(r2Key, image.bytes, { httpMetadata: { contentType: image.contentType }, onlyIf: { etagDoesNotMatch: "*" } });
  if (stored === null) throw new Error("A fresh media key already had an object");

  // Each write lands only while the request is still running with room and
  // the page still shows its original, checked again inside the batch.
  const stillOpen = sql`EXISTS (SELECT 1 FROM magic_polish_request r JOIN page p ON p.id = r.page_id
    WHERE r.id = ${row.id} AND r.status = 'running' AND r.versions_saved < ${magicPolishVersionsPerRequest} AND p.drawing_asset_id = r.source_asset_id)`;
  try {
    // insert().select() lists every column in schema order (schema/book.ts, schema/aiVersion.ts).
    const [, versions] = await ctx.db.batch([
      ctx.db.insert(asset).select(sql`
        SELECT ${assetId}, ${row.familyId}, ${row.bookId}, 'drawing', 'ready', ${r2Key}, ${image.contentType}, ${image.bytes.byteLength},
          ${row.requestedByParentUserId}, ${row.requestedByChildProfileId}, NULL, ${now.getTime()}, 'held', NULL
        WHERE ${stillOpen}`),
      ctx.db.insert(aiVersion).select(sql`
        SELECT ${versionId}, ${row.familyId}, ${row.bookId}, ${row.pageId}, 'drawing', ${assetId}, ${row.sourceAssetId},
          'magic_polish', ${provenance.provider}, ${provenance.model}, ${provenance.generatedAt.getTime()}, NULL, ${now.getTime()}, ${now.getTime()}
        WHERE EXISTS (SELECT 1 FROM asset WHERE asset.id = ${assetId})`).returning({ id: aiVersion.id }),
      ctx.db
        .update(magicPolishRequest)
        .set({ versionsSaved: sql`${magicPolishRequest.versionsSaved} + 1`, updatedAt: now })
        .where(and(eq(magicPolishRequest.id, row.id), sql`EXISTS (SELECT 1 FROM ai_version WHERE ai_version.id = ${versionId})`)),
    ]);
    if (versions.length === 0) {
      await bucket.delete(r2Key).catch(() => undefined);
      invalid("requestId");
    }
  } catch (error) {
    if (error instanceof InvalidInputError) throw error;
    await bucket.delete(r2Key).catch(() => undefined);
    throw error;
  }
  return { versionId, assetId };
}

/**
 * Check the stored image of one of the request's AI versions (SS-107), like
 * `moderateAsset`: passed shows it, flagged blocks it and files an
 * `image_moderation` flag, unavailable leaves it held. Authorized as
 * `magicPolish.run`; only an AI version on the request's page made from its
 * original.
 */
export async function moderateMagicPolishVersion(
  ctx: AccessContext,
  bucket: MediaBucket,
  moderator: AssetImageModerator,
  input: { readonly requestId: string; readonly assetId: string },
): Promise<AssetModerationOutcome> {
  const assetIdParsed = opaqueId.safeParse(input.assetId);
  if (!assetIdParsed.success) invalid("assetId");
  const { row } = await authorizedRequest(ctx, input.requestId);
  const [version] = await ctx.db
    .select({ id: aiVersion.id })
    .from(aiVersion)
    .where(
      and(
        eq(aiVersion.assetId, assetIdParsed.data),
        eq(aiVersion.pageId, row.pageId),
        eq(aiVersion.familyId, row.familyId),
        eq(aiVersion.sourceAssetId, row.sourceAssetId),
        eq(aiVersion.feature, "magic_polish"),
      ),
    );
  if (!version) invalid("assetId");
  return moderateStoredAsset(ctx, { bucket }, moderator, assetIdParsed.data, row.familyId);
}

async function finishRow(ctx: AccessContext, requestId: string, status: "done" | "failed", now: Date): Promise<void> {
  await ctx.db
    .update(magicPolishRequest)
    .set({ status, updatedAt: now, finishedAt: now })
    .where(and(eq(magicPolishRequest.id, requestId), inArray(magicPolishRequest.status, ["queued", "running"])));
}

/**
 * Finish the request (SS-83): `done` once the run made what it could, or
 * `failed` when it gave up. Authorized as `magicPolish.run`. A finished
 * request stays finished.
 */
export async function finishMagicPolishRun(ctx: AccessContext, input: { readonly requestId: string; readonly status: "done" | "failed" }, now: Date = new Date()): Promise<void> {
  if (input.status !== "done" && input.status !== "failed") invalid("status");
  const { row } = await authorizedRequest(ctx, input.requestId);
  await finishRow(ctx, row.id, input.status, now);
}

/**
 * A request that never finished is given up and deleted by the nightly rule
 * a day after it was asked for: far longer than the queue's retries take.
 */
export const magicPolishStaleAfterMs = 24 * 60 * 60 * 1000;

/** SQL for the retention rule: a request finished by `finishedBy`, or asked for by `staleBy` and never finished. */
export function dueMagicPolishRequest(finishedBy: number, staleBy: number) {
  return sql`((${magicPolishRequest.finishedAt} IS NOT NULL AND ${magicPolishRequest.finishedAt} <= ${finishedBy})
    OR (${magicPolishRequest.finishedAt} IS NULL AND ${lt(magicPolishRequest.createdAt, new Date(staleBy))}))`;
}
