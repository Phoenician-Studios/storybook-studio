import { and, eq, sql } from "drizzle-orm";
import { page } from "../schema";
import type { AccessContext } from "./context";
import { authorizeDraft, logDraftKept, type DraftAccess } from "./draftAccess";
import { InvalidInputError } from "./errors";
import { pageSnapshotStatements } from "./pageVersions";
import { getStoryPlan, type StoryPlanView } from "./storyPlans";

// Page drafts (SS-235; children's and family books since SS-240): who may ask
// for a first draft of a page's words (./draftAccess.ts), and what it starts
// from.
//
// Everything comes from D1. A draft is never stored, and reaches the page only
// through the author's own edit (`page.write`), logged first (`recordDraftKept`).

export interface PageDraftSourceRow extends DraftAccess {
  /** The page's place in the book, from 0. `text` holds the words already on it. */
  readonly position: number;
  /** The words on the page before, or empty. */
  readonly previousText: string;
  readonly plan: StoryPlanView;
}

/**
 * What a draft of `pageId` starts from, after checking the actor may ask.
 * Throws as `authorizeDraft` does, and `InvalidInputError("pages")`
 * when the book's pages weren't made from a story plan, or no longer match it.
 */
export async function getPageDraftSource(ctx: AccessContext, input: { readonly pageId: string }): Promise<PageDraftSourceRow> {
  const source = await authorizeDraft(ctx, input);
  const { bookId } = source.scope;
  const plan = await getStoryPlan(ctx, bookId);
  const pages = await ctx.db.select({ id: page.id, position: page.position }).from(page).where(eq(page.bookId, bookId));
  const position = pages.find((p) => p.id === source.pageId)?.position;
  if (plan === null || plan.pageCount !== pages.length || position === undefined || position >= plan.pageCount) throw new InvalidInputError("pages");
  const [previous] = position === 0 ? [] : await ctx.db.select({ text: page.text }).from(page).where(and(eq(page.bookId, bookId), eq(page.position, position - 1)));
  return { ...source, position, previousText: previous?.text ?? "", plan };
}

/**
 * Log that the author is putting this page's draft on the page (SS-240), which
 * is what makes the book's credit say so. Call it before the words go on the
 * page. The page as it is goes in its history first, so the author's words
 * without the draft can come back without its label (SS-248). Throws as
 * `authorizeDraft` and `logDraftKept` do.
 */
export async function recordDraftKept(ctx: AccessContext, input: { readonly pageId: string }): Promise<void> {
  const { scope, pageId } = await authorizeDraft(ctx, input);
  await logDraftKept(ctx, { scope, pageId, made: "page_draft" });
  await ctx.db.batch([
    ...pageSnapshotStatements(ctx.db, pageId, { reason: "before_ai", changes: sql`1`, always: true }),
    ctx.db.update(page).set({ wordsDraft: "page" }).where(eq(page.id, pageId)),
  ]);
}
