import { createServerAiClient, polishDrawing, serverImageModerator, type MagicPolishImageType } from "@storybook-studio/ai";
import {
  AccessDeniedError,
  InvalidInputError,
  consumeMagicPolishQuota,
  createDatabase,
  finishMagicPolishRun,
  magicPolishVersionsPerRequest,
  moderateMagicPolishVersion,
  readMagicPolishAiLevel,
  recordMagicPolishFlag,
  recordMagicPolishUse,
  saveMagicPolishVersion,
  startMagicPolishRun,
  type AccessContext,
  type D1Client,
  type MediaBucket,
} from "@storybook-studio/db/access";
import type { FlagEvaluator } from "@storybook-studio/flags";
import type { SystemActor } from "@storybook-studio/policy";
import type { JobContext, JobHandler } from "../consumer";
import { flagsFor } from "../flags";
import type { AiJob } from "../messages";
import { queueSettings } from "../queues";

// Magic Polish (SS-83): one `ai-jobs.run` message per request, its
// `aiRequestId` the `magic_polish_request` row the web app recorded when the
// child (or a grown-up) asked. The job acts as the `ai` system actor
// (packages/policy: `magicPolish.run` only, with VPC and ai_features on the
// page's family), built here, never from the message. Flow:
//
// 1. `startMagicPolishRun` claims the request and reads the page's original
//    from R2. A finished request, one whose drawing changed or whose
//    attempts are used, is acked and left alone.
// 2. The AI client (`createServerAiClient`) gets data functions keyed to the
//    request's requester, so the requester's AI level (Full), the family's
//    consent and flags, the family's and child's quota, the AI-use log and
//    the moderation-flag record all apply when the job runs, not only when it
//    was asked for. `polishDrawing` makes the missing versions, one call each,
//    through AI Gateway; the client moderates each image before releasing it.
// 3. Each released image is stored as a `held` AI version next to the
//    original, then its stored file is checked by image moderation
//    (`moderateMagicPolishVersion`): shown only once it passed.
// 4. The request is `done` (at least one version) or `failed`. If the
//    provider failed, or the quota was full that minute, and fewer than 2
//    versions exist yet, the message is retried by the queue (few, short retries: a child is waiting), and the
//    next run makes only the missing ones.
//
// Logs carry the request and job IDs, counts, reason codes and error class
// names only: never the drawing, a prompt or an image.

/** The AI job runner as the policy sees it. Built here, never from a message. */
export const aiActor: SystemActor = { kind: "system", job: "ai" };

/** At least this many versions, or a provider failure is worth another try (product plan §3.3a: 2–3). */
export const magicPolishEnough = 2;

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
    if (error instanceof AccessDeniedError) {
      // Retrying can't change a denial (consent withdrawn, an unknown request): ack it.
      ctx.log.log("warn", "magic_polish.denied", { ...fields, reason: error.reason });
      return;
    }
    if (error instanceof InvalidInputError) {
      ctx.log.log("warn", "magic_polish.invalid", { ...fields, field: error.field });
      return;
    }
    throw error;
  }
  if (start.kind === "skip") {
    ctx.log.log("info", "magic_polish.skipped", { ...fields, reason: start.reason });
    return;
  }
  const alreadySaved = magicPolishVersionsPerRequest - start.versionsWanted;
  if (start.versionsWanted === 0) {
    await finishMagicPolishRun(access, { requestId, status: "done" });
    return;
  }

  const env = ctx.env as unknown as Readonly<Record<string, unknown>>;
  const flags = deps.flags ? await deps.flags(ctx) : await flagsFor(ctx.env, ctx.log);
  const client = createServerAiClient({
    env,
    flags,
    data: {
      getAiLevelForPage: () => readMagicPolishAiLevel(access, { requestId }),
      consumeAiQuota: ({ units }) => consumeMagicPolishQuota(access, { requestId, units }),
      recordAiUse: (entry) => {
        if (entry.feature !== "magic_polish") throw new InvalidInputError("feature");
        return recordMagicPolishUse(access, { requestId, feature: "magic_polish", provider: entry.provider, model: entry.model, occurredAt: entry.occurredAt });
      },
      recordAiModerationFlag: (entry) => recordMagicPolishFlag(access, { requestId, category: entry.category, flaggedAt: entry.flaggedAt }),
    },
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    logger: ctx.log,
  });

  const result = await polishDrawing(client, {
    context: { feature: "magic_polish", ...start.call },
    drawing: { assetId: start.original.assetId, bytes: start.original.bytes, contentType: start.original.contentType as MagicPolishImageType },
    style: start.style,
    count: start.versionsWanted,
  });

  // The stored files are checked by the same image moderator the client used.
  const moderator = serverImageModerator({ env, flags, ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }), logger: ctx.log });
  let saved = 0;
  let stopped = false;
  for (const version of result.versions) {
    let stored;
    try {
      stored = await saveMagicPolishVersion(access, bucket, {
        requestId,
        provenance: { feature: "magic_polish", provider: version.provenance.provider, model: version.provenance.model, generatedAt: new Date(version.provenance.generatedAt) },
        image: { bytes: copyToArrayBuffer(version.image.bytes), contentType: version.image.contentType },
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
    saved += 1;
    // Without a moderator the version stays held: never shown until it passes.
    if (moderator !== null) await moderateMagicPolishVersion(access, bucket, moderator, { requestId, assetId: stored.assetId });
  }

  const total = alreadySaved + saved;
  const counts = { ...fields, saved, total, failed: result.failed, withheld: result.withheld };
  const retriesLeft = ctx.attempt <= queueSettings["ai-jobs"].maxRetries;
  // Worth another try: the provider failed, or the quota was full this minute (the retry comes later).
  const transient = result.failed > 0 || result.refused === "rate_limited";
  if (!stopped && transient && total < magicPolishEnough && retriesLeft) {
    ctx.log.log("warn", "magic_polish.retry", { ...counts, ...(result.refused === null ? {} : { reason: result.refused }) });
    throw new MagicPolishRetryError();
  }
  if (result.refused !== null) ctx.log.log("warn", "magic_polish.refused", { ...counts, reason: result.refused });
  await finishMagicPolishRun(access, { requestId, status: total > 0 ? "done" : "failed" });
  ctx.log.log("info", "magic_polish.finished", counts);
}

/** A fresh ArrayBuffer holding exactly `bytes` (the store takes an ArrayBuffer, never a shared view). */
function copyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
