import { and, asc, desc, eq, gte, lte, not } from "drizzle-orm";
import { z } from "zod";
import { aiUseLog, page } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { authorizeDraft, draftKeepWindowMs, draftUndone, logDraftKept, undoDraftKept, type DraftAccess } from "./draftAccess";
import { InvalidInputError } from "./errors";
import { loadBookResource, loadPageResource } from "./loaders";
import { updatePageText } from "./pages";
import { getStoryPlan, type StoryPlanView } from "./storyPlans";

// Story drafts (SS-238, owner decision 2026-12-26; children's and family books
// since SS-240): who may ask for a first draft of every empty page, what it
// starts from, and putting the words on the pages. The same people as page
// drafts (./draftAccess.ts).
//
// The drafted words go onto the empty pages when the author asks for them
// (SS-247). Each page is an
// ordinary save of that page's words (`page.write`: the story-text filter,
// the page's history and its credit all apply), and only on an empty page.

export interface StoryDraftSourceRow {
  /** Where a call lands, from D1 and the session (never the caller). */
  readonly scope: DraftAccess["scope"];
  readonly parentMode: boolean;
  /** The book's first page: where the call's AI level is read and its AI use logged. */
  readonly pageId: string;
  readonly plan: StoryPlanView;
  /** The book's pages, in order, with the words on them. */
  readonly pages: readonly { readonly id: string; readonly text: string }[];
}

const bookInput = z.object({ bookId: z.string().min(1).max(64) }).strict();
const undoInput = z.object({ pageId: z.string().min(1).max(64) }).strict();
const addInput = z.object({ pageId: z.string().min(1).max(64), text: z.string().refine((text) => text.trim() !== "") }).strict();

/**
 * What a draft of the book's empty pages starts from, after checking the
 * actor may ask. Throws as `authorizeDraft` does, and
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
  const { scope, parentMode } = await authorizeDraft(ctx, { pageId: first.id });
  const plan = await getStoryPlan(ctx, bookId);
  if (plan === null || plan.pageCount !== pages.length) throw new InvalidInputError("pages");
  return { scope, parentMode, pageId: first.id, plan, pages };
}

/**
 * Put a page's drafted words on `pageId`. Only
 * after a story draft was made for this book (within `draftKeepWindowMs`;
 * else `InvalidInputError("draft")`), and only while the page has no words:
 * otherwise nothing is written and `added` is false. The write checks that
 * again itself, so words saved from another tab meanwhile always win.
 *
 * The kept draft is logged on the page first (`logDraftKept`): a page can't
 * end up with AI words and no record.
 */
export async function addStoryDraftPage(ctx: AccessContext, input: { readonly pageId: string; readonly text: string }): Promise<{ readonly added: boolean }> {
  const parsed = addInput.safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { pageId, text } = parsed.data;
  const { scope, text: current } = await authorizeDraft(ctx, { pageId });
  await authorize(ctx, "page.write", await loadPageResource(ctx.db, pageId), { type: "page", id: pageId });
  if (current.trim() !== "") return { added: false };

  const kept = await logDraftKept(ctx, { scope, pageId, made: "story_draft" });
  try {
    await updatePageText(ctx, pageId, text, { onlyIfEmpty: true });
  } catch (error) {
    if (!(error instanceof InvalidInputError && error.field === "page_has_words")) throw error;
    // Nothing of the draft reached the page, so the book's credit mustn't say it did.
    await undoDraftKept(ctx, kept);
    return { added: false };
  }
  return { added: true };
}

export interface PageDraftState {
  /** AI drafted words that went onto this page, and the author hasn't undone them: the editor labels them. */
  readonly drafted: boolean;
  /** They were the page's first words (a story draft), so undoing them leaves it empty. */
  readonly canUndo: boolean;
}

/**
 * What AI drafted on this page, in any kind of book. `drafted` stays true
 * after the author changes the words, as the book's credit does, until they
 * undo them (`undoStoryDraftPage`). `canUndo` only when the last draft kept
 * here was a story draft, which goes on empty pages only: a draft added to
 * the author's own words (`page_draft`, always asked for on the page within
 * `draftKeepWindowMs` before) can't be told from them. Authorized as
 * `book.read`; undoing is authorized on its own.
 */
export async function getPageDraftState(ctx: AccessContext, pageId: string): Promise<PageDraftState> {
  const id = z.string().min(1).max(64).safeParse(pageId);
  if (!id.success) throw new InvalidInputError("pageId");
  const resource = await loadPageResource(ctx.db, id.data);
  await authorize(ctx, "book.read", resource === null ? null : resource.book, { type: "page", id: id.data });
  return loadPageDraftState(ctx, id.data);
}

/** The read itself, for a caller that has authorized it. */
async function loadPageDraftState(ctx: AccessContext, pageId: string): Promise<PageDraftState> {
  const [kept] = await ctx.db
    .select({ at: aiUseLog.occurredAt })
    .from(aiUseLog)
    .where(and(eq(aiUseLog.pageId, pageId), eq(aiUseLog.feature, "draft_kept"), not(draftUndone)))
    .orderBy(desc(aiUseLog.occurredAt))
    .limit(1);
  if (kept === undefined) return { drafted: false, canUndo: false };
  const [asked] = await ctx.db
    .select({ id: aiUseLog.id })
    .from(aiUseLog)
    .where(
      and(eq(aiUseLog.pageId, pageId), eq(aiUseLog.feature, "page_draft"), gte(aiUseLog.occurredAt, new Date(kept.at.getTime() - draftKeepWindowMs)), lte(aiUseLog.occurredAt, kept.at)),
    )
    .limit(1);
  return { drafted: true, canUndo: asked === undefined };
}

/**
 * Undo a story draft on one page (SS-248, owner decision 2026-12-26): the page
 * goes back to having no words, as before the draft, whatever the author has
 * changed since. The words it had are always kept in its history first. The
 * layout and the drawing stay. `page.write`, as deleting the words is: it
 * works with AI switched off. `InvalidInputError("draft")` when there is no
 * story draft to undo here.
 */
export async function undoStoryDraftPage(ctx: AccessContext, input: { readonly pageId: string }): Promise<void> {
  const parsed = undoInput.safeParse(input);
  if (!parsed.success) throw new InvalidInputError("pageId");
  const { pageId } = parsed.data;
  await authorize(ctx, "page.write", await loadPageResource(ctx.db, pageId), { type: "page", id: pageId });
  if (!(await loadPageDraftState(ctx, pageId)).canUndo) throw new InvalidInputError("draft");
  await updatePageText(ctx, pageId, "", { undoesDraft: true });
}
