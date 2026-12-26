import type { PageResource } from "@storybook-studio/policy";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { page } from "../schema";
import { aiLevelOnPage, type AiLevelForPage } from "./aiAccess";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadBookResource, loadPageResource } from "./loaders";
import { authorizePlan } from "./pageIdeas";
import { getStoryPlan, type StoryPlanView } from "./storyPlans";

// AI storylines (SS-239): who may ask for a few plots to pick from, and the
// plan they start from. The same people as page ideas: whoever may change the
// book's plan (`book.update`, and `book.useParentPlanner` for a parent board),
// with `aiAccess.read`: VPC and the family's ai_features consent.
//
// Nothing here writes: storylines are never stored. The parts the author
// picks are saved as cards of their own plan (`saveStoryPlan`), marked `ai`.

const inputSchema = z.object({ bookId: z.string().min(1).max(64) }).strict();

export interface StorylinesSource extends AiLevelForPage {
  /** The book's first page, where the call is logged; null until its pages are made, and then there is no call. */
  readonly pageId: string | null;
  /** The plan as saved, or null when nobody has started it. */
  readonly plan: StoryPlanView | null;
  /** The book is in parent mode, so its parent board is one (`plannerPlanFrom`). */
  readonly parentMode: boolean;
}

/**
 * The saved plan storylines start from and the AI level that applies, after
 * checking the actor may ask. The planner shows the button before the book has
 * pages, so until then the check and the level are for a page nobody is
 * credited on yet: the acting child and every child on the book still count.
 */
export async function getStorylinesSource(ctx: AccessContext, input: { readonly bookId: string }): Promise<StorylinesSource> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError("bookId");
  const { bookId } = parsed.data;
  const { parentMode } = await authorizePlan(ctx, bookId);
  const [first] = await ctx.db.select({ id: page.id }).from(page).where(eq(page.bookId, bookId)).orderBy(asc(page.position)).limit(1);
  const resource = first ? await loadPageResource(ctx.db, first.id) : await unmadePage(ctx, bookId);
  await authorize(ctx, "aiAccess.read", resource, first ? { type: "page", id: first.id } : { type: "book", id: bookId });
  if (resource === null) throw new Error("authorize() lets a missing page through");
  const [level, plan] = await Promise.all([aiLevelOnPage(ctx.db, resource, ctx.actor.kind === "child" ? ctx.actor.childProfileId : null), getStoryPlan(ctx, bookId)]);
  return { ...level, pageId: first?.id ?? null, plan, parentMode };
}

async function unmadePage(ctx: AccessContext, bookId: string): Promise<PageResource | null> {
  const book = await loadBookResource(ctx.db, bookId);
  return book === null ? null : { type: "page", book, pageId: "not-made-yet", credits: [] };
}
