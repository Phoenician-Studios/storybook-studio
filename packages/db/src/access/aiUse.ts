import { and, desc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { aiUseFeatures, aiUseLog } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadPageResource } from "./loaders";

// The per-book AI-use log (SS-82, CLAUDE.md "Log AI use per book"): one row
// per AI call whose output the AI client released (packages/ai, step 8). The
// client writes it after moderation and before it hands the output back; if
// the write fails, the output is withheld.
//
// The row holds the feature, the page, the provider and model, the time and
// who made the call (a parent, or which child). Never the child's input, a
// prompt or the output. The book, the family and the acting child come from
// D1 and the session, never from the caller.
//
// Retention (packages/policy retention.ts, `ai_use_log`): as long as the
// book. The rows go with the book, with their page (so deleting a child's
// profile, which deletes their pages, takes them too), with the child who
// made the call and with the family, all by foreign-key cascade.

const opaqueId = z.string().min(1).max(64);

const inputSchema = z
  .object({
    pageId: opaqueId,
    feature: z.enum(aiUseFeatures),
    provider: z.string().min(1).max(64).regex(/^[a-z0-9_-]+$/),
    model: z.string().min(1).max(128).regex(/^[A-Za-z0-9._:@/-]+$/),
    occurredAt: z.date().refine((d) => !Number.isNaN(d.getTime())),
  })
  .strict();

export type AiUseFeature = (typeof aiUseFeatures)[number];

export interface NewAiUse {
  readonly pageId: string;
  readonly feature: AiUseFeature;
  readonly provider: string;
  readonly model: string;
  readonly occurredAt: Date;
}

/**
 * Write one row of the AI-use log for an AI call on `pageId` (SS-82).
 * Authorized as `aiUse.record` on the page: whoever may change the page, with
 * VPC and the family's `ai_features` consent (the same people as the AI level
 * read). A denial throws `AccessDeniedError` (and is audited); the AI client
 * then withholds the output.
 */
export async function recordAiUse(ctx: AccessContext, input: NewAiUse): Promise<void> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { pageId, feature, provider, model, occurredAt } = parsed.data;

  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "aiUse.record", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");

  const child = ctx.actor.kind === "child" ? ctx.actor.childProfileId : null;
  // Parent-mode writing help (SS-80) is never a child's: a row claiming one for a child is refused.
  if (feature === "parent_writing_help" && child !== null) throw new InvalidInputError("feature");
  // An accepted suggestion (SS-78) is only ever written by `recordWordHelperAccepted`, which checks there was one to accept.
  // A kept draft (SS-240) is only ever written by `recordDraftKept` and `addStoryDraftPage`, after a draft.
  if (feature === "word_helper_accepted" || feature === "draft_kept") throw new InvalidInputError("feature");
  await ctx.db.insert(aiUseLog).values({
    familyId: resource.book.family.familyId,
    bookId: resource.book.bookId,
    pageId,
    actorType: child === null ? "parent" : "child",
    childProfileId: child,
    feature,
    provider,
    model,
    occurredAt,
  });
}

/**
 * How long after a word helper call its suggestions can still be accepted
 * (SS-78). The suggestions live only on the open editor's screen; half an
 * hour is longer than a child looks at three words.
 */
export const wordHelperAcceptWindowMs = 30 * 60 * 1000;

/** Suggestions one word helper call can offer at most (packages/ai `maxWordSuggestions`; a test in apps/web keeps the two in step). */
export const wordHelperSuggestionsPerCall = 3;

const acceptedSchema = z
  .object({
    pageId: opaqueId,
    occurredAt: z.date().refine((d) => !Number.isNaN(d.getTime())),
  })
  .strict();

export interface NewWordHelperAccept {
  readonly pageId: string;
  readonly occurredAt: Date;
}

/**
 * Log that the actor tapped "Use" on a word helper suggestion on `pageId`
 * (SS-78: accepted suggestions are logged in the per-book AI-use log):
 * feature `word_helper_accepted`, the page, the provider and model that made
 * the suggestion, the time and who. Never the words.
 *
 * Authorized as `aiUse.record` on the page, like every AI-use row (may
 * change the page, VPC, the family's `ai_features` consent). The row can
 * only follow a real suggestion: the same person (the same child, or a
 * grown-up) must have a `word_helper` call logged on this page within
 * `wordHelperAcceptWindowMs`, and no more acceptances than those calls could
 * have offered. Otherwise `InvalidInputError("suggestion")` and nothing is
 * written. The provider and model are copied from that call, never taken
 * from the caller.
 */
export async function recordWordHelperAccepted(ctx: AccessContext, input: NewWordHelperAccept): Promise<void> {
  const parsed = acceptedSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { pageId, occurredAt } = parsed.data;

  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "aiUse.record", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");

  const child = ctx.actor.kind === "child" ? ctx.actor.childProfileId : null;
  const since = new Date(occurredAt.getTime() - wordHelperAcceptWindowMs);
  const sameActorHere = and(
    eq(aiUseLog.pageId, pageId),
    eq(aiUseLog.actorType, child === null ? "parent" : "child"),
    child === null ? isNull(aiUseLog.childProfileId) : eq(aiUseLog.childProfileId, child),
    gte(aiUseLog.occurredAt, since),
    lte(aiUseLog.occurredAt, occurredAt),
  );
  const calls = await ctx.db
    .select({ provider: aiUseLog.provider, model: aiUseLog.model })
    .from(aiUseLog)
    .where(and(sameActorHere, eq(aiUseLog.feature, "word_helper")))
    .orderBy(desc(aiUseLog.occurredAt))
    .limit(50);
  const latest = calls[0];
  if (latest === undefined) throw new InvalidInputError("suggestion");
  const [accepted] = await ctx.db
    .select({ count: sql<number>`count(*)` })
    .from(aiUseLog)
    .where(and(sameActorHere, eq(aiUseLog.feature, "word_helper_accepted")));
  if ((accepted?.count ?? 0) >= calls.length * wordHelperSuggestionsPerCall) throw new InvalidInputError("suggestion");

  await ctx.db.insert(aiUseLog).values({
    familyId: resource.book.family.familyId,
    bookId: resource.book.bookId,
    pageId,
    actorType: child === null ? "parent" : "child",
    childProfileId: child,
    feature: "word_helper_accepted",
    provider: latest.provider,
    model: latest.model,
    occurredAt,
  });
}
