import type { PageResource } from "@storybook-studio/policy";
import { layoutHasPicture } from "@storybook-studio/book-layout";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { aiUseLog, aiVersion, aiVersionFeatures, asset, assetModerationNotes, magicPolishRequest, magicPolishStyles, moderationCategories, moderationFlag, page } from "../schema";
import { aiLevelOnPage, type AiLevelForPage } from "./aiAccess";
import { takeAiQuota, type AiQuotaResult } from "./aiQuota";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadPageResource } from "./loaders";
import type { MediaBucket } from "./media/context";
import { loadPagePictureInputs, type PagePictureInputs } from "./pagePictureSource";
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
// Page pictures (SS-237) use the same requests and the same job: the row's
// `feature` says which. They start from the page's words instead of its
// drawing (`requestPagePicture`, src/access/pagePicture.ts), and everything
// from the claim on is shared: the lease, the quota, the log, the checks.
//
// The original is never changed or deleted here, and no version is ever
// chosen: the picker (SS-84) opens on "Keep my drawing".

/** The most AI versions one request makes (product plan §3.3a: 2–3). */
export const magicPolishVersionsPerRequest = 3;
/** The most pictures one page picture request makes (SS-237). */
export const pagePictureVersionsPerRequest = 2;

/** The AI features a request can be for. */
export type ImageRequestFeature = (typeof aiVersionFeatures)[number];
const versionsPerRequest: Readonly<Record<ImageRequestFeature, number>> = { magic_polish: magicPolishVersionsPerRequest, page_picture: pagePictureVersionsPerRequest };

/** The most times the job may try one request (the first run and the queue's retries). */
export const magicPolishMaxAttempts = 3;

/**
 * How long one run holds a request (Codex review, PR #112): longer than a run
 * takes (3 image calls in parallel, each at most 2 minutes, then storing and
 * moderating). Another delivery can't claim the request while it is held. A
 * run that ends early (a retry, an error) releases it at once.
 */
export const magicPolishLeaseMs = 10 * 60 * 1000;

/**
 * An open request untouched this long is given up when the page is asked
 * again (a crashed run, or a job that was never delivered), so a page is
 * never stuck behind it.
 */
export const magicPolishAbandonedAfterMs = 15 * 60 * 1000;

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
  return openImageRequest(ctx, { resource, pageId, feature: "magic_polish", style, sourceAssetId: original.assetId }, now);
}

/**
 * Record the request, or return the page's open one for the same feature.
 * Internal: the caller has authorized the actor on the page and checked the
 * AI level.
 */
export async function openImageRequest(
  ctx: AccessContext,
  input: { readonly resource: PageResource; readonly pageId: string; readonly feature: ImageRequestFeature; readonly style: MagicPolishStyle; readonly sourceAssetId: string | null },
  now: Date,
): Promise<{ readonly request: MagicPolishRequestView; readonly created: boolean }> {
  const { resource, pageId, feature, style, sourceAssetId } = input;
  if (ctx.actor.kind !== "parent" && ctx.actor.kind !== "child") invalid("actor");
  const familyId = resource.book.family.familyId;
  const actingChild = ctx.actor.kind === "child" ? ctx.actor.childProfileId : null;

  // An open request nothing has touched for a while is given up, so the page can be asked again.
  await ctx.db
    .update(magicPolishRequest)
    .set({ status: "failed", runId: null, leaseUntil: null, updatedAt: now, finishedAt: now })
    .where(
      and(
        eq(magicPolishRequest.pageId, pageId),
        eq(magicPolishRequest.feature, feature),
        inArray(magicPolishRequest.status, ["queued", "running"]),
        lt(magicPolishRequest.updatedAt, new Date(now.getTime() - magicPolishAbandonedAfterMs)),
        sql`(${magicPolishRequest.leaseUntil} IS NULL OR ${magicPolishRequest.leaseUntil} < ${now.getTime()})`,
      ),
    );

  const id = crypto.randomUUID();
  const inserted = await ctx.db
    .insert(magicPolishRequest)
    .values({
      id,
      familyId,
      bookId: resource.book.bookId,
      pageId,
      feature,
      sourceAssetId,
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
    .where(and(eq(magicPolishRequest.pageId, pageId), eq(magicPolishRequest.feature, feature), inArray(magicPolishRequest.status, ["queued", "running"])));
  if (!open) throw new Error("Image request insert conflicted without an open request");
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
 * "making your magic…" and then the versions, or its latest page picture
 * request (SS-237). Authorized as `aiVersion.read`. Never says why a request
 * failed.
 */
export async function getMagicPolishStatus(ctx: AccessContext, input: { readonly pageId: string; readonly feature?: ImageRequestFeature }): Promise<MagicPolishRequestView | null> {
  const parsed = z.object({ pageId: opaqueId, feature: z.enum(aiVersionFeatures).default("magic_polish") }).strict().safeParse(input);
  if (!parsed.success) invalid("pageId");
  const { pageId, feature } = parsed.data;
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "aiVersion.read", resource, { type: "page", id: pageId });
  const [latest] = await ctx.db
    .select(viewColumns)
    .from(magicPolishRequest)
    .where(and(eq(magicPolishRequest.pageId, pageId), eq(magicPolishRequest.feature, feature)))
    .orderBy(desc(magicPolishRequest.createdAt), desc(magicPolishRequest.id))
    .limit(1);
  return latest ?? null;
}

// --------------------------------------------------------------- running --

type RequestRow = typeof magicPolishRequest.$inferSelect;

/** Load the request and authorize `action` on its page. A missing request and a refused one look the same. */
async function authorizedRequest(
  ctx: AccessContext,
  requestId: unknown,
  action: "magicPolish.run" | "magicPolish.cancel" = "magicPolish.run",
): Promise<{ row: RequestRow; resource: PageResource }> {
  const id = opaqueId.safeParse(requestId);
  if (!id.success) invalid("requestId");
  const [found] = await ctx.db.select({ pageId: magicPolishRequest.pageId }).from(magicPolishRequest).where(eq(magicPolishRequest.id, id.data));
  const resource = found ? await loadPageResource(ctx.db, found.pageId) : null;
  await authorize(ctx, action, resource, { type: "magic_polish_request", id: id.data });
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
      /** This run's token: storing versions, releasing and finishing need it. */
      readonly runId: string;
      readonly style: MagicPolishStyle;
      /** Versions still to make (the request's total minus those already stored). */
      readonly versionsWanted: number;
      /** The AI call's context: from D1, never from the message. */
      readonly call: { readonly familyId: string; readonly bookId: string; readonly pageId: string; readonly childProfileId: string | null };
      readonly work:
        /** The child's own drawing, the only input. */
        | { readonly feature: "magic_polish"; readonly original: { readonly assetId: string; readonly bytes: Uint8Array; readonly contentType: string } }
        /** The page's own words, and what goes with them (SS-237). */
        | ({ readonly feature: "page_picture" } & PagePictureInputs);
    }
  /** Nothing to do: already finished, held by another run, given up (too many attempts, the drawing changed), or its file is gone. */
  | { readonly kind: "skip"; readonly reason: "finished" | "in_progress" | "attempts_used" | "drawing_changed" | "original_unreadable" | "no_words" };

type RunWork = Extract<MagicPolishRunStart, { kind: "run" }>["work"];

/** The page still has the drawing the request was made with. For Magic Polish it must also still be showable. */
async function sourceUnchanged(ctx: AccessContext, row: RequestRow): Promise<boolean> {
  if (row.feature === "magic_polish") return row.sourceAssetId !== null && (await currentOriginal(ctx, row.pageId, row.familyId))?.assetId === row.sourceAssetId;
  const [now] = await ctx.db.select({ drawing: page.drawingAssetId }).from(page).where(eq(page.id, row.pageId));
  return now !== undefined && now.drawing === row.sourceAssetId;
}

/** What the run works from, or why there is nothing to work from. */
async function loadWork(ctx: AccessContext, bucket: MediaBucket, row: RequestRow): Promise<RunWork | "drawing_changed" | "original_unreadable" | "no_words"> {
  if (row.feature === "page_picture") {
    if (!(await sourceUnchanged(ctx, row))) return "drawing_changed";
    const inputs = await loadPagePictureInputs(ctx, bucket, row);
    return inputs === null || inputs.text.trim() === "" || !layoutHasPicture(inputs.layout) ? "no_words" : { feature: "page_picture", ...inputs };
  }
  const original = await currentOriginal(ctx, row.pageId, row.familyId);
  if (original === null || original.assetId !== row.sourceAssetId) return "drawing_changed";
  if (!(uploadContentTypes as readonly string[]).includes(original.contentType) || (original.byteSize !== null && original.byteSize > maxUploadBytes)) {
    return "original_unreadable";
  }
  const object = await bucket.get(original.r2Key);
  if (object === null) return "original_unreadable";
  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > maxUploadBytes) return "original_unreadable";
  return { feature: "magic_polish", original: { assetId: original.assetId, bytes, contentType: original.contentType } };
}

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
  // Another delivery is working on it now: leave it to that run.
  if (row.status === "running" && row.leaseUntil !== null && row.leaseUntil.getTime() > now.getTime()) return { kind: "skip", reason: "in_progress" };
  const giveUp = async (reason: Extract<MagicPolishRunStart, { kind: "skip" }>["reason"]): Promise<MagicPolishRunStart> => {
    await finishRow(ctx, row.id, "failed", now);
    return { kind: "skip", reason };
  };
  if (row.attempts >= magicPolishMaxAttempts) return giveUp("attempts_used");
  const work = await loadWork(ctx, bucket, row);
  if (typeof work === "string") return giveUp(work);

  // Claimed only while no other run holds it (queued, or running with no live lease), in one statement.
  const runId = crypto.randomUUID();
  const claimed = await ctx.db
    .update(magicPolishRequest)
    .set({ status: "running", attempts: sql`${magicPolishRequest.attempts} + 1`, runId, leaseUntil: new Date(now.getTime() + magicPolishLeaseMs), updatedAt: now })
    .where(
      and(
        eq(magicPolishRequest.id, row.id),
        eq(magicPolishRequest.attempts, row.attempts),
        sql`(${magicPolishRequest.status} = 'queued' OR (${magicPolishRequest.status} = 'running' AND (${magicPolishRequest.leaseUntil} IS NULL OR ${magicPolishRequest.leaseUntil} <= ${now.getTime()})))`,
      ),
    )
    .returning({ id: magicPolishRequest.id });
  // Another delivery claimed it at the same moment: let that one run it.
  if (claimed.length === 0) return { kind: "skip", reason: "in_progress" };

  return {
    kind: "run",
    requestId: row.id,
    runId,
    style: row.style,
    versionsWanted: Math.max(0, versionsPerRequest[row.feature] - row.versionsSaved),
    call: { familyId: row.familyId, bookId: row.bookId, pageId: row.pageId, childProfileId: requesterChild(row) },
    work,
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
    feature: z.enum(aiVersionFeatures),
    provider: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/),
    model: z.string().min(1).max(128).regex(/^[A-Za-z0-9._:@/-]+$/),
    occurredAt: z.date().refine((d) => !Number.isNaN(d.getTime())),
  })
  .strict();

/**
 * One AI-use log row for the request's call (SS-82: feature, page, model,
 * time, and the requester). Authorized as `magicPolish.run`. Only for the
 * request's own feature.
 */
export async function recordMagicPolishUse(
  ctx: AccessContext,
  input: { readonly requestId: string; readonly feature: ImageRequestFeature; readonly provider: string; readonly model: string; readonly occurredAt: Date },
): Promise<void> {
  const parsed = useSchema.safeParse(input);
  if (!parsed.success) invalid(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { row } = await authorizedRequest(ctx, parsed.data.requestId);
  if (parsed.data.feature !== row.feature) invalid("feature");
  const child = requesterChild(row);
  await ctx.db.insert(aiUseLog).values({
    familyId: row.familyId,
    bookId: row.bookId,
    pageId: row.pageId,
    actorType: child === null ? "parent" : "child",
    childProfileId: child,
    feature: row.feature,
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
    aiFeature: row.feature,
    createdAt: parsed.data.flaggedAt,
  });
}

const saveSchema = z
  .object({
    requestId: opaqueId,
    runId: opaqueId,
    provenance: z
      .object({
        feature: z.enum(aiVersionFeatures),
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
    moderationNote: z.enum(assetModerationNotes).optional(),
  })
  .strict();

/**
 * Store one released Magic Polish image as an AI version of the request's
 * page (SS-86), next to the original, never chosen and `held` until
 * `moderateMagicPolishVersion` passes the stored image (SS-107). Authorized as
 * `magicPolish.run`. Refused unless the request is running for this run, still has room,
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
    /** The run that claimed the request (`startMagicPolishRun`). Only it may store versions. */
    readonly runId: string;
    readonly provenance: { readonly feature: ImageRequestFeature; readonly provider: string; readonly model: string; readonly generatedAt: Date };
    readonly image: { readonly bytes: ArrayBuffer; readonly contentType: (typeof uploadContentTypes)[number] };
    /** What the AI client's check of the image noted for the parent (SS-205). The stored file's own check never clears it. */
    readonly moderationNote?: (typeof assetModerationNotes)[number];
  },
  now: Date = new Date(),
): Promise<{ readonly versionId: string; readonly assetId: string }> {
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) invalid(String(parsed.error.issues[0]?.path.join(".") ?? "input"));
  const { requestId, runId, provenance, image, moderationNote } = parsed.data;
  const { row } = await authorizedRequest(ctx, requestId);
  if (row.status !== "running" || row.runId !== runId || row.versionsSaved >= versionsPerRequest[row.feature]) invalid("requestId");
  if (provenance.feature !== row.feature) invalid("provenance.feature");
  if (!(await sourceUnchanged(ctx, row))) invalid("sourceAssetId");

  const [logged] = await ctx.db
    .select({ id: aiUseLog.id })
    .from(aiUseLog)
    .where(
      and(
        eq(aiUseLog.pageId, row.pageId),
        eq(aiUseLog.feature, row.feature),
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
    WHERE r.id = ${row.id} AND r.status = 'running' AND r.run_id = ${runId} AND r.versions_saved < ${versionsPerRequest[row.feature]} AND p.drawing_asset_id IS r.source_asset_id)`;
  try {
    // insert().select() lists every column in schema order (schema/book.ts, schema/aiVersion.ts).
    const [, versions] = await ctx.db.batch([
      ctx.db.insert(asset).select(sql`
        SELECT ${assetId}, ${row.familyId}, ${row.bookId}, 'drawing', 'ready', ${r2Key}, ${image.contentType}, ${image.bytes.byteLength},
          ${row.requestedByParentUserId}, ${row.requestedByChildProfileId}, NULL, ${now.getTime()}, 'held', NULL, ${moderationNote ?? null}
        WHERE ${stillOpen}`),
      ctx.db.insert(aiVersion).select(sql`
        SELECT ${versionId}, ${row.familyId}, ${row.bookId}, ${row.pageId}, 'drawing', ${assetId}, ${row.sourceAssetId},
          ${row.feature}, ${provenance.provider}, ${provenance.model}, ${provenance.generatedAt.getTime()}, NULL, ${now.getTime()}, ${now.getTime()}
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
        sql`${aiVersion.sourceAssetId} IS ${row.sourceAssetId}`,
        eq(aiVersion.feature, row.feature),
      ),
    );
  if (!version) invalid("assetId");
  return moderateStoredAsset(ctx, { bucket }, moderator, assetIdParsed.data, row.familyId);
}

/**
 * The request's stored versions and their moderation state (Codex review, PR
 * #112): the job re-checks `held` ones and counts only `passed` ones as made.
 * Authorized as `magicPolish.run`. Versions on the request's page, made from
 * its original by its feature since it was asked for.
 */
export async function listMagicPolishVersions(
  ctx: AccessContext,
  input: { readonly requestId: string },
): Promise<readonly { readonly assetId: string; readonly moderation: AssetModerationOutcome["status"] }[]> {
  const { row } = await authorizedRequest(ctx, input.requestId);
  return ctx.db
    .select({ assetId: aiVersion.assetId, moderation: asset.moderationStatus })
    .from(aiVersion)
    .innerJoin(asset, eq(asset.id, aiVersion.assetId))
    .where(
      and(
        eq(aiVersion.pageId, row.pageId),
        eq(aiVersion.familyId, row.familyId),
        sql`${aiVersion.sourceAssetId} IS ${row.sourceAssetId}`,
        eq(aiVersion.feature, row.feature),
        sql`${aiVersion.createdAt} >= ${row.createdAt.getTime()}`,
      ),
    )
    .orderBy(aiVersion.createdAt, aiVersion.id);
}

async function finishRow(ctx: AccessContext, requestId: string, status: "done" | "failed", now: Date, runId?: string): Promise<void> {
  await ctx.db
    .update(magicPolishRequest)
    .set({ status, runId: null, leaseUntil: null, updatedAt: now, finishedAt: now })
    .where(
      and(
        eq(magicPolishRequest.id, requestId),
        inArray(magicPolishRequest.status, ["queued", "running"]),
        ...(runId === undefined ? [] : [eq(magicPolishRequest.runId, runId)]),
      ),
    );
}

/**
 * Finish the request (SS-83): `done` once the run made what it could, or
 * `failed` when it gave up. Authorized as `magicPolish.run`; only the run
 * that holds it. A finished request stays finished.
 */
export async function finishMagicPolishRun(
  ctx: AccessContext,
  input: { readonly requestId: string; readonly runId: string; readonly status: "done" | "failed" },
  now: Date = new Date(),
): Promise<void> {
  if (input.status !== "done" && input.status !== "failed") invalid("status");
  if (!opaqueId.safeParse(input.runId).success) invalid("runId");
  const { row } = await authorizedRequest(ctx, input.requestId);
  await finishRow(ctx, row.id, input.status, now, input.runId);
}

/**
 * Let go of the request without finishing it (the queue will retry it, or
 * the run failed), so the next delivery can claim it at once. Authorized as
 * `magicPolish.run`; only the run that holds it.
 */
export async function releaseMagicPolishRun(ctx: AccessContext, input: { readonly requestId: string; readonly runId: string }, now: Date = new Date()): Promise<void> {
  if (!opaqueId.safeParse(input.runId).success) invalid("runId");
  const { row } = await authorizedRequest(ctx, input.requestId);
  await ctx.db
    .update(magicPolishRequest)
    .set({ runId: null, leaseUntil: null, updatedAt: now })
    .where(and(eq(magicPolishRequest.id, row.id), eq(magicPolishRequest.status, "running"), eq(magicPolishRequest.runId, input.runId)));
}

/**
 * Close a request the AI job may not run (Codex review, PR #112): the family
 * withdrew VPC or ai_features after it was asked for. Authorized as
 * `magicPolish.cancel`, which needs no consent because it reads and sends
 * nothing: it only marks the request failed, so the page can be asked again
 * once consent is back. A request another run holds is left to that run.
 */
export async function cancelMagicPolishRequest(ctx: AccessContext, input: { readonly requestId: string }, now: Date = new Date()): Promise<void> {
  const { row } = await authorizedRequest(ctx, input.requestId, "magicPolish.cancel");
  await ctx.db
    .update(magicPolishRequest)
    .set({ status: "failed", runId: null, leaseUntil: null, updatedAt: now, finishedAt: now })
    .where(
      and(
        eq(magicPolishRequest.id, row.id),
        inArray(magicPolishRequest.status, ["queued", "running"]),
        sql`(${magicPolishRequest.leaseUntil} IS NULL OR ${magicPolishRequest.leaseUntil} <= ${now.getTime()})`,
      ),
    );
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
