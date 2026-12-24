"use server";

import { AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError, aiLevelAllows, askPageIdeas } from "@storybook-studio/ai";
import { isStoryPageCount } from "@storybook-studio/book-layout";
import {
  AccessDeniedError,
  InvalidInputError,
  choosePageIdeas,
  getAiLevelForPage,
  getBook,
  getPageIdeasSource,
  getStoryPlan,
  offerPageIdeas,
} from "@storybook-studio/db/access";
import type { Actor } from "@storybook-studio/policy";
import { z } from "zod";
import { aiClientFor } from "@/lib/ai/server";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { plannerPlanFrom } from "@/lib/planner/plans";
import { pageIdeasPlanFrom } from "./plan";
import type { PageIdeasResult, PageIdeasView } from "./types";
import { loadPageIdeasView } from "./view";

// AI page ideas (SS-234, owner decision 2026-12-24): at AI level Full, one
// idea per page from the book's saved story plan. Offered, never applied.
//
// On the server, in order:
//   1. The actor is the verified session (the kid-mode child first, else the
//      parent). The request names only the book.
//   2. `getPageIdeasSource` (`book.update`, and `aiAccess.read` on the first
//      page: VPC and ai_features consent; a parent board is the family's
//      parent's) gives the plan as saved in D1.
//   3. `getAiLevelForPage` gives the AI level and where the call lands.
//      Below Full stops here.
//   4. `askPageIdeas` with the request's AI client: the client checks the
//      level again, the flags (`ai-helpers`, `ai-page-ideas`) and the quota,
//      moderates the answer and logs the call in the book's AI-use log.
//   5. `offerPageIdeas` keeps the ideas as offered. Only the author's own tap
//      (`choosePageIdeasAction`) puts them in the outline. The browser never
//      sends an idea, so nothing but a moderated answer can be stored.
//
// Nothing here writes page text. Refusals come back as fixed reasons; only
// the error name or refusal reason is logged, never the plan or the ideas.

const bookInput = z.object({ bookId: z.string().min(1).max(64) }).strict();
const choiceInput = z.discriminatedUnion("choice", [
  bookInput.extend({ choice: z.literal("use"), offerId: z.string().min(1).max(64) }).strict(),
  bookInput.extend({ choice: z.enum(["keep_mine", "remove"]) }).strict(),
]);

const unavailable = { ok: false, reason: "unavailable" } as const;

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

/** Ask for ideas for the book's pages, and keep them as offered. */
export async function askPageIdeasAction(raw: unknown): Promise<PageIdeasResult> {
  const parsed = bookInput.safeParse(raw);
  if (!parsed.success) return unavailable;
  const { bookId } = parsed.data;
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  const ctx = { db, actor };
  try {
    const source = await getPageIdeasSource(ctx, { bookId });
    const { pageCount } = source.plan;
    if (pageCount === null || !isStoryPageCount(pageCount)) return unavailable;
    const { aiLevel, scope } = await getAiLevelForPage(ctx, { pageId: source.pageId });
    if (!aiLevelAllows(aiLevel, "page_ideas")) return unavailable;
    if (scope.familyId !== source.familyId || scope.bookId !== bookId) return unavailable;

    const client = await aiClientFor(actor);
    const plan = pageIdeasPlanFrom(plannerPlanFrom(source.plan, source.parentMode), pageCount);
    const result = await askPageIdeas(client, { context: { ...scope, pageId: source.pageId }, plan }, { logger: serverLog });
    switch (result.kind) {
      case "ideas":
        return { ok: true, ...(await offerPageIdeas(ctx, { bookId, ideas: result.ideas })) };
      case "none":
        return { ok: false, reason: "no_ideas" };
      case "needs_plan":
        return { ok: false, reason: "needs_plan" };
      case "too_long":
        return { ok: false, reason: "too_long" };
      case "stood_down":
        return { ok: false, reason: "check_words" };
    }
  } catch (error) {
    if (error instanceof AiRefusedError) {
      serverLog.log("warn", "page_ideas.refused", { reason: error.reason });
      return unavailable;
    }
    if (
      error instanceof AccessDeniedError ||
      error instanceof InvalidInputError ||
      error instanceof AiOutputBlockedError ||
      error instanceof AiProviderError ||
      error instanceof AiUseLogError
    ) {
      serverLog.log("warn", "page_ideas.failed", { error: errorName(error) });
      return unavailable;
    }
    throw error;
  }
}

/** The author's answer: use the offered ideas, keep their own outline, or drop the ideas in use. */
export async function choosePageIdeasAction(raw: unknown): Promise<PageIdeasResult> {
  const parsed = choiceInput.safeParse(raw);
  if (!parsed.success) return unavailable;
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  try {
    return { ok: true, ...(await choosePageIdeas({ db, actor }, parsed.data)) };
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
      serverLog.log("warn", "page_ideas.choice_refused", { error: errorName(error) });
      return unavailable;
    }
    throw error;
  }
}

/** What the planner shows of page ideas, for a book whose pages were just made. Null: nothing. */
export async function loadPageIdeasAction(raw: unknown): Promise<PageIdeasView | null> {
  const parsed = bookInput.safeParse(raw);
  if (!parsed.success) return null;
  const actor = await sessionActor();
  if (!actor) return null;
  const { db } = await getBindings();
  const ctx = { db, actor };
  try {
    const { familyId } = await getBook(ctx, parsed.data.bookId);
    return (await loadPageIdeasView(ctx, familyId, await getStoryPlan(ctx, parsed.data.bookId))) ?? null;
  } catch (error) {
    if (error instanceof AccessDeniedError) return null;
    throw error;
  }
}
