import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { book, page, storyPlan } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadBookResource, loadPageResource } from "./loaders";
import { getStoryPlan, pageIdeasSchema, storedPageIdeas, type PageIdeaList, type StoredPageIdeas, type StoryPlanView } from "./storyPlans";

// AI page ideas (SS-234): one idea per page, made from the book's own story
// plan and kept with it (`story_plan.page_ideas`). Ideas are always stored as
// *offered* first, by the server, straight from the moderated answer; the
// author then uses them or keeps their own outline. They are planning notes:
// never page text, never printed or shared, and gone with the plan.
//
// Whoever may change the book (`book.update`) decides about them. Making and
// using them also needs `aiAccess.read` on the book's first page: VPC, the
// family's ai_features consent, and someone who may change that page. The
// call is logged on that page, so the two always agree. On a parent-mode
// book with a parent board, only the family's parent (`book.useParentPlanner`).

const bookIdSchema = z.string().min(1).max(64);

/** What the author can do with ideas: take the offered ones, turn those down, or drop the ones in use. */
export const pageIdeaChoices = ["use", "keep_mine", "remove"] as const;
export type PageIdeaChoice = (typeof pageIdeaChoices)[number];

const offerSchema = z.object({ bookId: bookIdSchema, ideas: pageIdeasSchema }).strict();
const chooseSchema = z.discriminatedUnion("choice", [
  z.object({ bookId: bookIdSchema, choice: z.literal("use"), offerId: z.string().min(1).max(64) }).strict(),
  z.object({ bookId: bookIdSchema, choice: z.enum(["keep_mine", "remove"]) }).strict(),
]);
export type PageIdeasDecision = z.infer<typeof chooseSchema>;

export interface PageIdeasSource {
  /** The book's first page: where the call's AI level is read and its AI use logged. */
  readonly pageId: string;
  readonly familyId: string;
  readonly plan: StoryPlanView;
  /** The book is in parent mode, so its parent board is one (`plannerPlanFrom`). */
  readonly parentMode: boolean;
}

/** Check the actor may change this book's plan. */
async function authorizePlan(ctx: AccessContext, bookId: string): Promise<{ readonly familyId: string; readonly parentMode: boolean }> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.update", resource, { type: "book", id: bookId });
  if (resource === null) throw new Error("authorize() lets a missing book through");
  const [row] = await ctx.db
    .select({ mode: book.mode, structure: storyPlan.structure })
    .from(book)
    .leftJoin(storyPlan, eq(storyPlan.bookId, book.id))
    .where(eq(book.id, bookId));
  const parentMode = row?.mode === "parent";
  if (parentMode && row.structure === "parent_board") await authorize(ctx, "book.useParentPlanner", resource, { type: "book", id: bookId });
  return { familyId: resource.family.familyId, parentMode };
}

/** The book's first page, after checking the actor may use AI on it. */
async function authorizeAi(ctx: AccessContext, bookId: string): Promise<string> {
  const [first] = await ctx.db.select({ id: page.id }).from(page).where(eq(page.bookId, bookId)).orderBy(asc(page.position)).limit(1);
  if (!first) throw new InvalidInputError("pages");
  await authorize(ctx, "aiAccess.read", await loadPageResource(ctx.db, first.id), { type: "page", id: first.id });
  return first.id;
}

/**
 * The saved plan page ideas start from, after checking the actor may ask.
 * `InvalidInputError("pages")` while the book's pages aren't made yet.
 */
export async function getPageIdeasSource(ctx: AccessContext, input: { readonly bookId: string }): Promise<PageIdeasSource> {
  const parsed = z.object({ bookId: bookIdSchema }).strict().safeParse(input);
  if (!parsed.success) throw new InvalidInputError("bookId");
  const { bookId } = parsed.data;
  const { familyId, parentMode } = await authorizePlan(ctx, bookId);
  const pageId = await authorizeAi(ctx, bookId);
  const plan = await getStoryPlan(ctx, bookId);
  if (plan === null || plan.pageCount === null) throw new InvalidInputError("pages");
  return { pageId, familyId, plan, parentMode };
}

/** Offer ideas the AI client released: kept next to any in use, which stay until the author takes these. */
export async function offerPageIdeas(ctx: AccessContext, input: { readonly bookId: string; readonly ideas: PageIdeaList }): Promise<StoredPageIdeas> {
  const parsed = offerSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError("ideas");
  const { bookId, ideas } = parsed.data;
  await authorizePlan(ctx, bookId);
  await authorizeAi(ctx, bookId);
  const { stored, pageCount } = await readIdeas(ctx, bookId);
  if (ideas.length !== pageCount) throw new InvalidInputError("ideas");
  return writeIdeas(ctx, bookId, { offered: { id: crypto.randomUUID(), ideas }, chosen: stored.chosen });
}

/**
 * The author's decision. "use" takes the offered ideas, only if they are
 * still the ones the author saw (`offerId`), else `InvalidInputError("offerId")`.
 * Turning ideas down or dropping them needs no AI consent, so it always works.
 */
export async function choosePageIdeas(ctx: AccessContext, decision: PageIdeasDecision): Promise<StoredPageIdeas> {
  const parsed = chooseSchema.safeParse(decision);
  if (!parsed.success) throw new InvalidInputError("choice");
  const { bookId } = parsed.data;
  await authorizePlan(ctx, bookId);
  if (parsed.data.choice === "use") await authorizeAi(ctx, bookId);
  const { stored } = await readIdeas(ctx, bookId);
  switch (parsed.data.choice) {
    case "use":
      if (stored.offered === null || stored.offered.id !== parsed.data.offerId) throw new InvalidInputError("offerId");
      return writeIdeas(ctx, bookId, { offered: null, chosen: stored.offered.ideas });
    case "keep_mine":
      return writeIdeas(ctx, bookId, { offered: null, chosen: stored.chosen });
    case "remove":
      return writeIdeas(ctx, bookId, { offered: null, chosen: null });
  }
}

async function readIdeas(ctx: AccessContext, bookId: string): Promise<{ readonly stored: StoredPageIdeas; readonly pageCount: number }> {
  const [row] = await ctx.db.select({ pageIdeas: storyPlan.pageIdeas, pageCount: storyPlan.pageCount }).from(storyPlan).where(eq(storyPlan.bookId, bookId));
  if (!row || row.pageCount === null) throw new InvalidInputError("pages");
  return { stored: storedPageIdeas(row.pageIdeas, row.pageCount) ?? { offered: null, chosen: null }, pageCount: row.pageCount };
}

async function writeIdeas(ctx: AccessContext, bookId: string, next: StoredPageIdeas): Promise<StoredPageIdeas> {
  const now = new Date();
  await ctx.db.batch([
    ctx.db
      .update(storyPlan)
      .set({ pageIdeas: next.offered === null && next.chosen === null ? null : next, updatedAt: now })
      .where(eq(storyPlan.bookId, bookId)),
    ctx.db.update(book).set({ lastEditedAt: now }).where(eq(book.id, bookId)),
  ]);
  return next;
}
