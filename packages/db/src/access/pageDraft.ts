import { and, eq } from "drizzle-orm";
import { page } from "../schema";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { getParentWritingHelpSource, type ParentWritingHelpSource } from "./parentWritingHelp";
import { getStoryPlan, type StoryPlanView } from "./storyPlans";

// Parent-mode page drafts (SS-235, owner decision 2026-12-24): who may ask
// for a first draft of a page's words, and what it starts from. The same
// people as parent writing help (`page.useParentWritingHelp`): the family's
// parent, in a parent session, on a book in parent mode, with VPC and the
// family's ai_features consent. Never a child, a co-author or staff.
//
// Everything comes from D1. Nothing here writes: a draft is never stored, and
// reaches the page only through the parent's own edit (`page.update`).

export interface PageDraftSourceRow extends ParentWritingHelpSource {
  /** The page's place in the book, from 0. `text` holds the words already on it. */
  readonly position: number;
  /** The words on the page before, or empty. */
  readonly previousText: string;
  readonly plan: StoryPlanView;
}

/**
 * What a draft of `pageId` starts from, after checking the actor may ask.
 * Throws as `getParentWritingHelpSource` does, and `InvalidInputError("pages")`
 * when the book's pages weren't made from a story plan, or no longer match it.
 */
export async function getPageDraftSource(ctx: AccessContext, input: { readonly pageId: string }): Promise<PageDraftSourceRow> {
  const source = await getParentWritingHelpSource(ctx, input);
  const { bookId } = source.scope;
  const plan = await getStoryPlan(ctx, bookId);
  const pages = await ctx.db.select({ id: page.id, position: page.position }).from(page).where(eq(page.bookId, bookId));
  const position = pages.find((p) => p.id === source.pageId)?.position;
  if (plan === null || plan.pageCount !== pages.length || position === undefined || position >= plan.pageCount) throw new InvalidInputError("pages");
  const [previous] = position === 0 ? [] : await ctx.db.select({ text: page.text }).from(page).where(and(eq(page.bookId, bookId), eq(page.position, position - 1)));
  return { ...source, position, previousText: previous?.text ?? "", plan };
}
