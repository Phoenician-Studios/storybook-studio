"use server";

import { AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError, aiLevelAllows, askPageDraft } from "@storybook-studio/ai";
import { isStoryPageCount } from "@storybook-studio/book-layout";
import { AccessDeniedError, InvalidInputError, getAiLevelForPage, getPageDraftSource, keepPageVersion, recordDraftKept } from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { z } from "zod";
import { aiClientFor } from "@/lib/ai/server";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { pageIdeasPlanFrom } from "@/lib/pageIdeas/plan";
import { plannerPlanFrom } from "@/lib/planner/plans";
import type { PageDraftActionResult } from "./types";

// Page drafts (SS-235, owner decision 2026-12-24; children's and family books
// since SS-240, owner decision 2026-12-26): a first draft of one page's words,
// from the author's own saved story plan. One page per ask; every empty page
// at once is the story draft (lib/storyDraft, SS-238).
//
// On the server, in order:
//   1. The actor is the verified session (the kid-mode child first, else the
//      parent). The request names only the page, and whether to write it a new
//      way.
//   2. `getPageDraftSource` says who may ask (VPC and ai_features consent; in
//      a parent-written book the family's parent only, else whoever may write
//      the page) and gives the plan and the words, all from D1.
//   3. `getAiLevelForPage` (`aiAccess.read`) gives the AI level and where the
//      call lands. Below Full stops here (a child on the book holds it to
//      that child's level).
//   4. `askPageDraft` with the request's AI client: the client checks the
//      level again, the flags (`ai-helpers`, `ai-page-draft`) and the quota,
//      moderates the draft and logs the call in the book's AI-use log.
//
// The draft is only shown. Nothing here writes to the page or stores the
// draft: the author's own "Add to my page" does, as an ordinary edit, once
// `keepPageDraftAction` has logged it for the book's credit. Only the error
// name or refusal reason is logged, never the plan or the draft.

// `rewrite` (SS-238): a new version of the page, to take the place of its words, instead of carrying on from them.
const input = z.object({ pageId: z.string().min(1).max(64), rewrite: z.boolean().optional() }).strict();

const unavailable = { ok: false, reason: "unavailable" } as const;

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

export async function askPageDraftAction(raw: unknown): Promise<PageDraftActionResult> {
  const parsed = input.safeParse(raw);
  if (!parsed.success) return unavailable;
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { pageId, rewrite = false } = parsed.data;
  const { db } = await getBindings();
  const ctx = { db, actor };

  try {
    const source = await getPageDraftSource(ctx, { pageId });
    const { pageCount } = source.plan;
    if (pageCount === null || !isStoryPageCount(pageCount)) return unavailable;
    const { aiLevel, scope } = await getAiLevelForPage(ctx, { pageId });
    if (!aiLevelAllows(aiLevel, "page_draft")) return unavailable;
    if (scope.childProfileId !== source.scope.childProfileId || scope.familyId !== source.scope.familyId || scope.bookId !== source.scope.bookId) return unavailable;

    const client = await aiClientFor(actor);
    const result = await askPageDraft(
      client,
      {
        context: { ...scope, pageId },
        source: {
          parentMode: source.parentMode,
          plan: pageIdeasPlanFrom(plannerPlanFrom(source.plan, source.parentMode), pageCount),
          ideas: source.plan.pageIdeas?.chosen ?? null,
          position: source.position,
          previousWords: source.previousText,
          pageWords: source.text,
          rewrite,
        },
      },
      { logger: serverLog },
    );
    switch (result.kind) {
      case "draft":
        return { ok: true, draft: result.draft, label: { text: result.label.text, kidText: result.label.kidText } };
      case "none":
        return { ok: false, reason: "no_draft" };
      case "needs_plan":
        return { ok: false, reason: "needs_plan" };
      case "too_long":
        return { ok: false, reason: "too_long" };
      case "stood_down":
        return { ok: false, reason: result.reason };
    }
  } catch (error) {
    if (error instanceof AiRefusedError) {
      serverLog.log("warn", "page_draft.refused", { reason: error.reason });
      return unavailable;
    }
    if (
      error instanceof AccessDeniedError ||
      error instanceof InvalidInputError ||
      error instanceof AiOutputBlockedError ||
      error instanceof AiProviderError ||
      error instanceof AiUseLogError
    ) {
      serverLog.log("warn", "page_draft.failed", { error: errorName(error) });
      return unavailable;
    }
    throw error;
  }
}

/**
 * The author is about to put the page's draft on the page, as they left it.
 * With `rewrite` it takes the place of the words there, so the page is saved
 * in its history first (SS-238). Then the kept draft is logged, which is what
 * the book's credit reads (SS-240). The words only go on the page after `ok`.
 */
export async function keepPageDraftAction(raw: unknown): Promise<{ readonly ok: boolean }> {
  const parsed = input.safeParse(raw);
  if (!parsed.success) return { ok: false };
  const actor = await sessionActor();
  if (!actor) return { ok: false };
  const { pageId, rewrite = false } = parsed.data;
  const { db } = await getBindings();
  try {
    if (rewrite) await keepPageVersion({ db, actor }, pageId);
    await recordDraftKept({ db, actor }, { pageId });
    return { ok: true };
  } catch (error) {
    if (!(error instanceof AccessDeniedError || error instanceof InvalidInputError)) throw error;
    serverLog.log("warn", "page_draft.keep_refused", { error: errorName(error) });
    return { ok: false };
  }
}
