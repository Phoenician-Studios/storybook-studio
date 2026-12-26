import { createServerAiClient, drawPagePictures, polishDrawing, serverImageModerator, type AiClient, type ImageCallsResult, type MagicPolishImageType } from "@storybook-studio/ai";
import { pageGeometry } from "@storybook-studio/book-layout";
import {
  AccessDeniedError,
  InvalidInputError,
  cancelMagicPolishRequest,
  consumeMagicPolishQuota,
  createDatabase,
  finishMagicPolishRun,
  listMagicPolishVersions,
  moderateMagicPolishVersion,
  readMagicPolishAiLevel,
  recordMagicPolishFlag,
  recordMagicPolishUse,
  releaseMagicPolishRun,
  saveMagicPolishVersion,
  startMagicPolishRun,
  type AccessContext,
  type D1Client,
  type ImageRequestFeature,
  type MagicPolishRunStart,
  type MediaBucket,
} from "@storybook-studio/db/access";
import type { FlagEvaluator } from "@storybook-studio/flags";
import { recordAiImageMetric } from "@storybook-studio/observability";
import type { SystemActor } from "@storybook-studio/policy";
import type { JobContext, JobHandler } from "../consumer";
import { flagsFor } from "../flags";
import type { AiJob } from "../messages";
import { pagePictureSource } from "../pagePictureSource";
import { queueSettings } from "../queues";

// Magic Polish (SS-83): one `ai-jobs.run` message per request, its
// `aiRequestId` the `magic_polish_request` row the web app recorded when the
// child (or a grown-up) asked. The job acts as the `ai` system actor
// (packages/policy: `magicPolish.run` only, with VPC and ai_features on the
// page's family), built here, never from the message. Flow:
//
// 1. `startMagicPolishRun` claims the request for this run (a token and a
//    lease, so an overlapping delivery leaves it alone) and reads the page's
//    original from R2. A finished request, one another run holds, one whose
//    drawing changed or whose attempts are used, is acked and left alone. A
//    request the job may no longer run (consent withdrawn) is closed with
//    `cancelMagicPolishRequest`, which processes no child data, so the page
//    can be asked again.
// 2. The AI client (`createServerAiClient`) gets data functions keyed to the
//    request's requester, so the requester's AI level (Full), the family's
//    consent and flags, the family's and child's quota, the AI-use log and
//    the moderation-flag record all apply when the job runs, not only when it
//    was asked for. `polishDrawing` makes the missing versions, one call each,
//    through AI Gateway; the client moderates each image before releasing it.
// 3. Each released image is stored as a `held` AI version next to the
//    original, then its stored file is checked by image moderation
//    (`moderateMagicPolishVersion`): shown only once it passed. A version
//    still held (the check was unavailable) is checked again by the retry,
//    first thing, and never regenerated.
// 4. The request is `done` (at least one version shown) or `failed`. If the
//    provider failed, or the quota was full that minute, and fewer than 2
//    versions exist yet, the message is retried by the queue (few, short retries: a child is waiting), and the
//    next run makes only the missing ones.
//
// Page pictures (SS-237) are the same job: the request row's `feature` says
// which AI helper runs. `drawPagePictures` starts from the page's saved words,
// read from D1 when the job runs, instead of its drawing. Every step above is
// the same, except that one shown picture is enough.
//
// An image over 4 MB can't be moderated, so the client withholds it (SS-202):
// it is never stored, never retried and the child sees the usual friendly
// failure if no other version was made. The quota it used isn't given back.
//
// Logs carry the request and job IDs, counts, reason codes, size buckets and
// error class names only: never the drawing, the page's words, a prompt, an image or its exact
// size. The size metric (AI_METRICS) carries no ID at all.

/** The AI job runner as the policy sees it. Built here, never from a message. */
export const aiActor: SystemActor = { kind: "system", job: "ai" };

/** At least this many versions, or a provider failure is worth another try (product plan §3.3a: 2–3 for Magic Polish). */
export const enoughVersions: Readonly<Record<ImageRequestFeature, number>> = { magic_polish: 2, page_picture: 1 };

/** Thrown to make the queue retry the message: the provider failed and too few versions exist yet. */
export class MagicPolishRetryError extends Error {
  override name = "MagicPolishRetryError";
}

export interface AiJobDeps {
  /** The gateway's fetch. Tests pass a fake; never a real call in tests or CI. */
  readonly fetch?: typeof fetch;
  /** For tests: the flags. Production reads the Flagship binding (src/flags.ts). */
  readonly flags?: (ctx: JobContext) => Promise<FlagEvaluator>;
}

export function createAiJobHandler(deps: AiJobDeps = {}): JobHandler<"ai-jobs"> {
  return (job, ctx) => runMagicPolish(job, ctx, deps);
}

export const handleAiJob: JobHandler<"ai-jobs"> = createAiJobHandler();

async function runMagicPolish(job: AiJob, ctx: JobContext, deps: AiJobDeps): Promise<void> {
  const access: AccessContext = { db: createDatabase(ctx.env.DB as D1Client), actor: aiActor };
  const bucket = ctx.env.MEDIA as MediaBucket;
  const requestId = job.aiRequestId;
  const fields = { jobId: job.jobId, aiRequestId: requestId };

  let start;
  try {
    start = await startMagicPolishRun(access, bucket, requestId);
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
      // Retrying can't change a denial (consent withdrawn, an unknown request): close it and ack.
      ctx.log.log("warn", error instanceof AccessDeniedError ? "magic_polish.denied" : "magic_polish.invalid", {
        ...fields,
        ...(error instanceof AccessDeniedError ? { reason: error.reason } : { field: error.field }),
      });
      await cancelMagicPolishRequest(access, { requestId }).catch((cancelError: unknown) => {
        // A request that doesn't exist (or another family's ID) can't be cancelled either: nothing to close.
        if (!(cancelError instanceof AccessDeniedError || cancelError instanceof InvalidInputError)) throw cancelError;
      });
      return;
    }
    throw error;
  }
  if (start.kind === "skip") {
    ctx.log.log("info", "magic_polish.skipped", { ...fields, reason: start.reason });
    return;
  }
  const runId = start.runId;
  try {
    await runClaimed(start, { job, ctx, deps, access, bucket, fields });
  } catch (error) {
    // Let go at once, so the queue's retry can claim it (the lease would otherwise hold it).
    await releaseMagicPolishRun(access, { requestId, runId }).catch(() => undefined);
    throw error;
  }
}

interface RunScope {
  readonly job: AiJob;
  readonly ctx: JobContext;
  readonly deps: AiJobDeps;
  readonly access: AccessContext;
  readonly bucket: MediaBucket;
  readonly fields: Readonly<Record<string, string>>;
}

async function runClaimed(start: Extract<MagicPolishRunStart, { kind: "run" }>, { ctx, deps, access, bucket, fields }: RunScope): Promise<void> {
  const { requestId, runId } = start;
  const { feature } = start.work;
  const env = ctx.env as unknown as Readonly<Record<string, unknown>>;
  const flags = deps.flags ? await deps.flags(ctx) : await flagsFor(ctx.env, ctx.log);
  // The stored files are checked by the same image moderator the client used.
  const moderator = serverImageModerator({ env, flags, ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }), logger: ctx.log });
  const checkStored = async (assetId: string) => {
    // Without a moderator the version stays held: never shown until it passes.
    if (moderator !== null) await moderateMagicPolishVersion(access, bucket, moderator, { requestId, assetId });
  };

  // Versions an earlier run stored but couldn't get checked (the check was unavailable) are checked again first.
  for (const version of await listMagicPolishVersions(access, { requestId })) {
    if (version.moderation === "held") await checkStored(version.assetId);
  }

  let failed = 0;
  let withheld = 0;
  let refused: ImageCallsResult["refused"] = null;
  let stopped = false;
  if (start.versionsWanted > 0) {
    const client = createServerAiClient({
      env,
      flags,
      data: {
        getAiLevelForPage: () => readMagicPolishAiLevel(access, { requestId }),
        consumeAiQuota: ({ units }) => consumeMagicPolishQuota(access, { requestId, units }),
        recordAiUse: (entry) => {
          if (entry.feature !== feature) throw new InvalidInputError("feature");
          return recordMagicPolishUse(access, { requestId, feature, provider: entry.provider, model: entry.model, occurredAt: entry.occurredAt });
        },
        recordAiModerationFlag: (entry) => recordMagicPolishFlag(access, { requestId, category: entry.category, flaggedAt: entry.flaggedAt }),
      },
      ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
      logger: ctx.log,
    });

    const result = await makeVersions(client, start, ctx, fields);
    ({ failed, withheld, refused } = result);
    // Before anything is stored, so a failed save can't lose it.
    logOutputSizes(feature, result.outputs, ctx, fields);

    for (const version of result.versions) {
      let stored;
      try {
        stored = await saveMagicPolishVersion(access, bucket, {
          requestId,
          runId,
          provenance: { feature, provider: version.provenance.provider, model: version.provenance.model, generatedAt: new Date(version.provenance.generatedAt) },
          image: { bytes: copyToArrayBuffer(version.image.bytes), contentType: version.image.contentType },
          ...(version.imageNote === undefined ? {} : { moderationNote: version.imageNote }),
        });
      } catch (error) {
        // The page changed under the run (a new drawing), or the request filled up: keep what is stored.
        if (error instanceof InvalidInputError) {
          stopped = true;
          ctx.log.log("warn", "magic_polish.save_refused", { ...fields, field: error.field });
          break;
        }
        throw error;
      }
      await checkStored(stored.assetId);
    }
  }

  // Only versions that passed the stored-file check count as made: a held one can't be shown or chosen.
  const versions = await listMagicPolishVersions(access, { requestId });
  const shown = versions.filter((v) => v.moderation === "passed").length;
  const held = versions.filter((v) => v.moderation === "held").length;
  const counts = { ...fields, shown, held, failed, withheld };
  const retriesLeft = ctx.attempt <= queueSettings["ai-jobs"].maxRetries;
  // Worth another try: the provider failed or the quota was full this minute (while too few
  // are shown), or a stored version is still waiting on its check (the retry checks it again).
  const transient = ((failed > 0 || refused === "rate_limited") && !stopped && shown < enoughVersions[feature]) || (held > 0 && moderator !== null);
  if (transient && retriesLeft) {
    ctx.log.log("warn", "magic_polish.retry", { ...counts, ...(refused === null ? {} : { reason: refused }) });
    throw new MagicPolishRetryError();
  }
  if (refused !== null) ctx.log.log("warn", "magic_polish.refused", { ...counts, reason: refused });
  await finishMagicPolishRun(access, { requestId, runId, status: shown > 0 ? "done" : "failed" });
  ctx.log.log("info", "magic_polish.finished", counts);
}

const nothingMade: ImageCallsResult = { versions: [], failed: 0, withheld: 0, refused: null, outputs: [] };

/** Run the request's AI helper for the versions still missing. */
async function makeVersions(client: AiClient, start: Extract<MagicPolishRunStart, { kind: "run" }>, ctx: JobContext, fields: Readonly<Record<string, string>>): Promise<ImageCallsResult> {
  const { work, call, versionsWanted: count } = start;
  if (work.feature === "magic_polish") {
    const { assetId, bytes, contentType } = work.original;
    return polishDrawing(client, { context: { feature: "magic_polish", ...call }, drawing: { assetId, bytes, contentType: contentType as MagicPolishImageType }, style: start.style, count });
  }
  const box = pageGeometry("hardcover_8_5x8_5", work.layout).picture;
  // A layout with no picture box never gets a run (`startMagicPolishRun`).
  if (box === undefined) return nothingMade;
  const result = await drawPagePictures(client, { context: { feature: "page_picture", ...call }, source: pagePictureSource(work), box, reference: work.reference, count });
  if (result.kind === "made") return result;
  // No call was made, and a retry would read the same words: the request ends as failed.
  ctx.log.log("info", "magic_polish.no_call", { ...fields, reason: result.reason });
  return nothingMade;
}

/** How big the model's images were (SS-202): counts per size bucket in the log, and one metric per image. */
function logOutputSizes(feature: ImageRequestFeature, outputs: ImageCallsResult["outputs"], ctx: JobContext, fields: Readonly<Record<string, string>>): void {
  if (outputs.length === 0) return;
  const outputSizes: Partial<Record<(typeof outputs)[number]["size"], number>> = {};
  for (const { size, outcome } of outputs) {
    outputSizes[size] = (outputSizes[size] ?? 0) + 1;
    recordAiImageMetric(ctx.env.AI_METRICS, ctx.env.APP_ENV, { feature, size, outcome }, ctx.log);
  }
  ctx.log.log("info", "magic_polish.outputs", { ...fields, outputSizes });
}

/** A fresh ArrayBuffer holding exactly `bytes` (the store takes an ArrayBuffer, never a shared view). */
function copyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
