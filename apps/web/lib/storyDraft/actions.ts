"use server";

import { AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError, aiLevelAllows, askStoryDraft } from "@storybook-studio/ai";
import { isStoryPageCount } from "@storybook-studio/book-layout";
import { AccessDeniedError, InvalidInputError, addStoryDraftPage, getAiLevelForPage, getBook, getStoryDraftSource, undoStoryDraftPage, type AccessContext } from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { z } from "zod";
import { aiClientFor } from "@/lib/ai/server";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { pageIdeasPlanFrom } from "@/lib/pageIdeas/plan";
import { plannerPlanFrom } from "@/lib/planner/plans";
import type { FilledPageView, StoryDraftView, StoryDraftWriteResult } from "./types";
import { loadStoryDraftView } from "./view";

// Story drafts (SS-238, owner decision 2026-12-26; children's and family books
// since SS-240): a first draft of every page that has no words yet, from the
// author's own saved plan, put straight onto those pages (owner direction,
// 2026-12-26, SS-247).
//
// One tap, on the server, in order:
//   1. The actor is the verified session (the kid-mode child first, else the
//      parent). The request names only the book.
//   2. `getStoryDraftSource` says who may ask (VPC and ai_features consent; in
//      a parent-written book the family's parent only, else whoever may write
//      the pages) and gives the plan and the pages' words, all from D1.
//   3. `getAiLevelForPage` (`aiAccess.read`) gives the AI level and where the
//      call lands. Below Full stops here (a child on the book holds it to
//      that child's level).
//   4. `askStoryDraft` with the request's AI client: the client checks the
//      level again, the flags (`ai-helpers`, `ai-page-draft`) and the quota,
//      moderates the draft and logs the call in the book's AI-use log.
//
//   5. `addStoryDraftPage` saves each page's words, only while the page is
//      empty, and logs them on it for the book's credit and its label.
//
// It all happens in the one call, so the pages fill even if the author moves
// on meanwhile. They change any page in the editor. Only the error name or
// refusal reason is logged, never the plan or the words.

const bookInput = z.object({ bookId: z.string().min(1).max(64) }).strict();

const unavailable = { ok: false, reason: "unavailable" } as const;

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

/** Save the drafted words onto their pages, one by one. Words already on a page stay; a page that can't be saved is left empty. */
async function fillPages(ctx: AccessContext, pages: readonly FilledPageView[]): Promise<{ readonly filled: readonly FilledPageView[]; readonly failed: readonly number[] }> {
  const filled: FilledPageView[] = [];
  const failed: number[] = [];
  for (const page of pages) {
    try {
      if ((await addStoryDraftPage(ctx, { pageId: page.pageId, text: page.words })).added) filled.push(page);
    } catch (error) {
      if (!(error instanceof AccessDeniedError || error instanceof InvalidInputError)) throw error;
      serverLog.log("warn", "story_draft.add_refused", { error: errorName(error) });
      failed.push(page.number);
    }
  }
  return { filled, failed };
}

/** Write first words onto the book's empty pages. */
export async function writeStoryDraftAction(raw: unknown): Promise<StoryDraftWriteResult> {
  const parsed = bookInput.safeParse(raw);
  if (!parsed.success) return unavailable;
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { bookId } = parsed.data;
  const { db } = await getBindings();
  const ctx = { db, actor };

  try {
    const source = await getStoryDraftSource(ctx, { bookId });
    const { pageCount } = source.plan;
    if (pageCount === null || !isStoryPageCount(pageCount)) return unavailable;
    const { aiLevel, scope } = await getAiLevelForPage(ctx, { pageId: source.pageId });
    if (!aiLevelAllows(aiLevel, "story_draft")) return unavailable;
    if (scope.childProfileId !== source.scope.childProfileId || scope.familyId !== source.scope.familyId || scope.bookId !== source.scope.bookId) return unavailable;

    const client = await aiClientFor(actor);
    const result = await askStoryDraft(
      client,
      {
        context: { ...scope, pageId: source.pageId },
        source: {
          parentMode: source.parentMode,
          plan: pageIdeasPlanFrom(plannerPlanFrom(source.plan, source.parentMode), pageCount),
          ideas: source.plan.pageIdeas?.chosen ?? null,
          pageWords: source.pages.map((page) => page.text),
        },
      },
      { logger: serverLog },
    );
    switch (result.kind) {
      case "draft": {
        const drafted = new Map(result.pages.map((page) => [page.position, page.words]));
        const pages = source.pages.flatMap(({ id }, position) => {
          const words = drafted.get(position);
          return words === undefined ? [] : [{ pageId: id, number: position + 1, words }];
        });
        const missing = source.pages.flatMap(({ text }, position) => (text.trim() === "" && !drafted.has(position) ? [position + 1] : []));
        const { filled, failed } = await fillPages(ctx, pages);
        if (filled.length === 0 && failed.length > 0) return unavailable;
        return { ok: true, filled, missing: [...missing, ...failed].sort((a, b) => a - b) };
      }
      case "none":
        return { ok: false, reason: "no_draft" };
      case "all_written":
      case "needs_plan":
      case "too_long":
        return { ok: false, reason: result.kind };
      case "stood_down":
        return { ok: false, reason: result.reason };
    }
  } catch (error) {
    if (error instanceof AiRefusedError) {
      serverLog.log("warn", "story_draft.refused", { reason: error.reason });
      return unavailable;
    }
    if (
      error instanceof AccessDeniedError ||
      error instanceof InvalidInputError ||
      error instanceof AiOutputBlockedError ||
      error instanceof AiProviderError ||
      error instanceof AiUseLogError
    ) {
      serverLog.log("warn", "story_draft.failed", { error: errorName(error) });
      return unavailable;
    }
    throw error;
  }
}

const pageInput = z.object({ pageId: z.string().min(1).max(64) }).strict();

/** Take a story draft's words off one page again (SS-248). No AI call, so no AI level: whoever may write the page may. */
export async function undoStoryDraftAction(raw: unknown): Promise<{ readonly ok: boolean }> {
  const parsed = pageInput.safeParse(raw);
  if (!parsed.success) return { ok: false };
  const actor = await sessionActor();
  if (!actor) return { ok: false };
  const { db } = await getBindings();
  try {
    await undoStoryDraftPage({ db, actor }, parsed.data);
    return { ok: true };
  } catch (error) {
    if (!(error instanceof AccessDeniedError || error instanceof InvalidInputError)) throw error;
    serverLog.log("warn", "story_draft.undo_refused", { error: errorName(error) });
    return { ok: false };
  }
}

/** Whether the planner offers a story draft, for a book whose pages were just made. Null: not offered. */
export async function loadStoryDraftAction(raw: unknown): Promise<StoryDraftView | null> {
  const parsed = bookInput.safeParse(raw);
  if (!parsed.success) return null;
  const actor = await sessionActor();
  if (!actor) return null;
  const { bookId } = parsed.data;
  const { db } = await getBindings();
  const ctx = { db, actor };
  try {
    const { familyId } = await getBook(ctx, bookId);
    return (await loadStoryDraftView(ctx, familyId, bookId)) ?? null;
  } catch (error) {
    if (error instanceof AccessDeniedError) return null;
    throw error;
  }
}
