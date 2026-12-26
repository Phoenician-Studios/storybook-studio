"use server";

import { AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError, aiLevelAllows, askStoryDraft } from "@storybook-studio/ai";
import { isStoryPageCount } from "@storybook-studio/book-layout";
import { AccessDeniedError, InvalidInputError, addStoryDraftPage, getAiLevelForPage, getBook, getStoryDraftSource } from "@storybook-studio/db/access";
import { z } from "zod";
import { aiClientFor } from "@/lib/ai/server";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { pageIdeasPlanFrom } from "@/lib/pageIdeas/plan";
import { plannerPlanFrom } from "@/lib/planner/plans";
import { maxPageTextLength } from "@/lib/voice/wav";
import type { StoryDraftAddResult, StoryDraftAskResult, StoryDraftView } from "./types";
import { loadStoryDraftView } from "./view";

// Parent-mode story drafts (SS-238, owner decision 2026-12-26): a first draft
// of every page that has no words yet, from the parent's own saved plan.
//
// Asking, on the server, in order:
//   1. The actor is the verified parent session. A kid-mode device is refused
//      (the child is checked first). The request names only the book.
//   2. `getStoryDraftSource` (`page.useParentWritingHelp`: the family's
//      parent, VPC, ai_features consent; a book in parent mode with a plan)
//      gives the plan and the pages' words, all from D1.
//   3. `getAiLevelForPage` (`aiAccess.read`) gives the AI level and where the
//      call lands. Below Full stops here (a child on the book holds it to
//      that child's level).
//   4. `askStoryDraft` with the request's AI client: the client checks the
//      level again, the flags (`ai-helpers`, `ai-page-draft`) and the quota,
//      refuses a call carrying a child, moderates the draft and logs the call
//      in the book's AI-use log.
//
// The draft is only shown. The parent changes the pages, picks the ones to
// keep, and adds each with `addStoryDraftPageAction`: an ordinary save of one
// empty page's words, logged on that page. Only the error name or refusal
// reason is logged, never the plan or the words.

const bookInput = z.object({ bookId: z.string().min(1).max(64) }).strict();
const addInput = z.object({ pageId: z.string().min(1).max(64), text: z.string().trim().min(1).max(maxPageTextLength) }).strict();

const unavailable = { ok: false, reason: "unavailable" } as const;

/** Draft the words for the book's empty pages. */
export async function askStoryDraftAction(raw: unknown): Promise<StoryDraftAskResult> {
  const parsed = bookInput.safeParse(raw);
  if (!parsed.success) return unavailable;
  // Never in kid mode: the child on the device is checked first.
  if (await currentChild()) return unavailable;
  const actor = await currentParent();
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
    if (scope.childProfileId !== null || scope.familyId !== source.scope.familyId || scope.bookId !== source.scope.bookId) return unavailable;

    const client = await aiClientFor(actor);
    const result = await askStoryDraft(
      client,
      {
        context: { ...scope, pageId: source.pageId },
        source: {
          plan: pageIdeasPlanFrom(plannerPlanFrom(source.plan, true), pageCount),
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
        return { ok: true, pages, missing, label: { text: result.label.text, kidText: result.label.kidText } };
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

/** Add one drafted page the parent kept, as they left it. Words already on the page stay, and nothing is added. */
export async function addStoryDraftPageAction(raw: unknown): Promise<StoryDraftAddResult> {
  const parsed = addInput.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "failed" };
  if (await currentChild()) return { ok: false, reason: "failed" };
  const actor = await currentParent();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  try {
    return { ok: true, ...(await addStoryDraftPage({ db, actor }, parsed.data)) };
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
      serverLog.log("warn", "story_draft.add_refused", { error: errorName(error) });
      return { ok: false, reason: "failed" };
    }
    throw error;
  }
}

/** Whether the planner offers a story draft, for a book whose pages were just made. Null: not offered. */
export async function loadStoryDraftAction(raw: unknown): Promise<StoryDraftView | null> {
  const parsed = bookInput.safeParse(raw);
  if (!parsed.success || (await currentChild())) return null;
  const actor = await currentParent();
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
