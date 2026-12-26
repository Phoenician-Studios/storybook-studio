import { and, asc, desc, eq, gte } from "drizzle-orm";
import { z } from "zod";
import { aiUseLog, page } from "../schema";
import { recordAiUse } from "./aiUse";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadBookResource, loadPageResource } from "./loaders";
import { updatePageText } from "./pages";
import { getParentWritingHelpSource, type ParentWritingHelpSource } from "./parentWritingHelp";
import { getStoryPlan, type StoryPlanView } from "./storyPlans";

// Parent-mode story drafts (SS-238, owner decision 2026-12-26): who may ask
// for a first draft of every empty page, what it starts from, and adding the
// pages the parent keeps. The same people as page drafts (SS-235,
// `page.useParentWritingHelp`): the family's parent, in a parent session, on
// a book in parent mode, with VPC and the family's ai_features consent. Never
// a child, a co-author or staff.
//
// A draft is never stored until the parent adds it. Each page is then an
// ordinary save of that page's words (`page.write`: the story-text filter,
// the page's history and its credit all apply), and only on an empty page.

/** How long after a story draft its pages can still be added: a parent may read it through and come back. */
export const storyDraftAddWindowMs = 24 * 60 * 60 * 1000;

export interface StoryDraftSourceRow {
  /** Where a call lands, from D1 and the session (never the caller). The acting child is always null. */
  readonly scope: ParentWritingHelpSource["scope"];
  /** The book's first page: where the call's AI level is read and its AI use logged. */
  readonly pageId: string;
  readonly plan: StoryPlanView;
  /** The book's pages, in order, with the words on them. */
  readonly pages: readonly { readonly id: string; readonly text: string }[];
}

const bookInput = z.object({ bookId: z.string().min(1).max(64) }).strict();
const addInput = z.object({ pageId: z.string().min(1).max(64), text: z.string().refine((text) => text.trim() !== "") }).strict();

/**
 * What a draft of the book's empty pages starts from, after checking the
 * actor may ask. Throws as `getParentWritingHelpSource` does, and
 * `InvalidInputError("pages")` when the book has no pages yet, or they weren't
 * made from a story plan or no longer match it.
 */
export async function getStoryDraftSource(ctx: AccessContext, input: { readonly bookId: string }): Promise<StoryDraftSourceRow> {
  const parsed = bookInput.safeParse(input);
  if (!parsed.success) throw new InvalidInputError("bookId");
  const { bookId } = parsed.data;
  await authorize(ctx, "book.update", await loadBookResource(ctx.db, bookId), { type: "book", id: bookId });
  const pages = await ctx.db.select({ id: page.id, text: page.text }).from(page).where(eq(page.bookId, bookId)).orderBy(asc(page.position));
  const [first] = pages;
  if (first === undefined) throw new InvalidInputError("pages");
  const { scope } = await getParentWritingHelpSource(ctx, { pageId: first.id });
  const plan = await getStoryPlan(ctx, bookId);
  if (plan === null || plan.pageCount !== pages.length) throw new InvalidInputError("pages");
  return { scope, pageId: first.id, plan, pages };
}

/**
 * Add a drafted page the parent kept, as they left it, to `pageId`. Only
 * after a story draft was made for this book (within `storyDraftAddWindowMs`;
 * else `InvalidInputError("draft")`), and only while the page has no words:
 * otherwise nothing is written and `added` is false. The write checks that
 * again itself, so words saved from another tab meanwhile always win.
 *
 * The page's AI use is logged first, with the provider and model of that
 * draft, never the caller's: a page can't end up with AI words and no record.
 */
export async function addStoryDraftPage(ctx: AccessContext, input: { readonly pageId: string; readonly text: string }): Promise<{ readonly added: boolean }> {
  const parsed = addInput.safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { pageId, text } = parsed.data;
  const { scope, text: current } = await getParentWritingHelpSource(ctx, { pageId });
  await authorize(ctx, "page.write", await loadPageResource(ctx.db, pageId), { type: "page", id: pageId });
  if (current.trim() !== "") return { added: false };

  const now = new Date();
  const since = new Date(now.getTime() - storyDraftAddWindowMs);
  const drafts = await ctx.db
    .select({ pageId: aiUseLog.pageId, provider: aiUseLog.provider, model: aiUseLog.model })
    .from(aiUseLog)
    .where(and(eq(aiUseLog.bookId, scope.bookId), eq(aiUseLog.feature, "story_draft"), gte(aiUseLog.occurredAt, since)))
    .orderBy(desc(aiUseLog.occurredAt));
  const [latest] = drafts;
  if (latest === undefined) throw new InvalidInputError("draft");
  if (!drafts.some((row) => row.pageId === pageId)) {
    await recordAiUse(ctx, { pageId, feature: "story_draft", provider: latest.provider, model: latest.model, occurredAt: now });
  }
  try {
    await updatePageText(ctx, pageId, text, { onlyIfEmpty: true });
  } catch (error) {
    if (error instanceof InvalidInputError && error.field === "page_has_words") return { added: false };
    throw error;
  }
  return { added: true };
}
