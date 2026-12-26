import { eq } from "drizzle-orm";
import { z } from "zod";
import { book, storyPageCounts, storyPlan } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadBookResource } from "./loaders";

// A book's story plan (SS-67, product plan §3.1): the answers a child (or a
// parent) gives in the planner before writing. One plan per book. The plan
// belongs to the book, so it's read and saved as the book: `book.read` and
// `book.update`, the same people who can see and change the book.
//
// Answers are kept exactly as entered. The plan is planning notes: it is not
// printed, shared or published, so it isn't in the story-text filter's fields
// (SS-106); page text written from it is scanned when it's saved.

/**
 * Plan structures the planner can save: the Junior five-card spine (SS-67),
 * the Explorer board (SS-68): a character sheet, a setting, a story type and
 * beginning, middle and end cards, and the parent board (SS-69): the same
 * board plus a parent template, for parent-authored books only.
 */
export const storyPlanStructures = ["junior_spine", "explorer_board", "parent_board"] as const;
export type StoryPlanStructure = (typeof storyPlanStructures)[number];

/**
 * The Explorer story types (product plan §3.1). Each is a set of prompts,
 * never generated text. Plans store the ID: never rename or remove one (fairy
 * tale to big feelings came with SS-133, the last three with SS-226).
 */
export const explorerStoryTypes = ["adventure", "mystery", "friendship", "how_to", "poems", "fairy_tale", "funny", "animal_tale", "big_feelings", "valuable_lesson", "superhero", "supervillain"] as const;
export type ExplorerStoryType = (typeof explorerStoryTypes)[number];

/**
 * The parent-mode templates (SS-69, product plan §3.1). Each is a set of
 * prompts we wrote, never generated text: the parent writes every word. Plans
 * store the ID: never rename or remove one (the last four came with SS-133).
 */
export const parentTemplates = ["bedtime", "first_day_of_school", "new_sibling", "family_history", "memory_book", "birthday", "big_first", "family_trip", "our_pet"] as const;
export type ParentTemplate = (typeof parentTemplates)[number];

export const maxAnswerTextLength = 500;
const maxAnswers = 20;
/** Cards per column of the Explorer board. */
export const maxBoardCards = 12;
const maxCardTextLength = 200;

const answerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("choice"), choiceId: z.string().min(1).max(64) }).strict(),
  z.object({ kind: z.literal("typed"), text: z.string().max(maxAnswerTextLength) }).strict(),
]);

const field = z.string().max(maxAnswerTextLength);
const cards = z
  // `ai`: the card came from an AI storyline (SS-239), so the planner and the outline keep its label.
  .array(z.object({ id: z.string().min(1).max(64), text: z.string().max(maxCardTextLength), ai: z.literal(true).optional() }).strict())
  .max(maxBoardCards)
  .refine((list) => new Set(list.map((c) => c.id)).size === list.length, "duplicate card");

/**
 * Boards saved before SS-226 hold one `storyType` (or null). They read as a
 * list, and are stored as one from their next save. Anything else is left for
 * the schema to check.
 */
export function upgradeBoardAnswers(answers: unknown): unknown {
  if (typeof answers !== "object" || answers === null || !("storyType" in answers) || "storyTypes" in answers) return answers;
  const { storyType, ...rest } = answers;
  return { ...rest, storyTypes: storyType === null ? [] : [storyType] };
}

const explorerSchema = z
  .object({
    character: z.object({ name: field, traits: field, wants: field }).strict(),
    setting: z.object({ place: field, when: field }).strict(),
    storyTypes: z.array(z.enum(explorerStoryTypes)).refine((list) => new Set(list).size === list.length, "duplicate story type"),
    board: z.object({ beginning: cards, middle: cards, end: cards }).strict(),
  })
  .strict();

const parentBoardSchema = explorerSchema.extend({ template: z.enum(parentTemplates).nullable() }).strict();

const planSchema = z.discriminatedUnion("structure", [
  z
    .object({
      structure: z.literal("junior_spine"),
      answers: z
        .record(z.string().min(1).max(40), answerSchema)
        .refine((answers) => Object.keys(answers).length <= maxAnswers, "too many answers"),
    })
    .strict(),
  z.object({ structure: z.literal("explorer_board"), answers: z.preprocess(upgradeBoardAnswers, explorerSchema) }).strict(),
  z.object({ structure: z.literal("parent_board"), answers: z.preprocess(upgradeBoardAnswers, parentBoardSchema) }).strict(),
]);

export type StoryPlanAnswer = z.infer<typeof answerSchema>;
export type ExplorerAnswers = z.infer<typeof explorerSchema>;
export type ParentBoardAnswers = z.infer<typeof parentBoardSchema>;

export type StoryPlanInput =
  | { readonly structure: "junior_spine"; readonly answers: Readonly<Record<string, StoryPlanAnswer>> }
  | { readonly structure: "explorer_board"; readonly answers: ExplorerAnswers }
  | { readonly structure: "parent_board"; readonly answers: ParentBoardAnswers };

/** The longest AI page idea (packages/ai `maxPageIdeaLength`; a test in apps/web keeps the two in step). */
export const maxStoredPageIdeaLength = 260;

/** One AI idea per page, in page order; null where a page has none (SS-234). */
export const pageIdeasSchema = z
  .array(z.string().min(1).max(maxStoredPageIdeaLength).nullable())
  .refine((ideas) => (storyPageCounts as readonly number[]).includes(ideas.length), "one per page");
export type PageIdeaList = readonly (string | null)[];

const storedPageIdeasSchema = z
  .object({ offered: z.object({ id: z.string().min(1).max(64), ideas: pageIdeasSchema }).strict().nullable(), chosen: pageIdeasSchema.nullable() })
  .strict();

export interface StoredPageIdeas {
  /** Offered and not answered yet. The ID names this set, so a choice is about the ideas the author saw. */
  readonly offered: { readonly id: string; readonly ideas: PageIdeaList } | null;
  /** The ideas the author chose to use. */
  readonly chosen: PageIdeaList | null;
}

/** Stored ideas for a book of `pageCount` pages, or null when there are none it can use. */
export function storedPageIdeas(value: unknown, pageCount: number | null): StoredPageIdeas | null {
  const parsed = storedPageIdeasSchema.safeParse(value);
  if (!parsed.success) return null;
  const { offered, chosen } = parsed.data;
  return {
    offered: offered !== null && offered.ideas.length === pageCount ? offered : null,
    chosen: chosen !== null && chosen.length === pageCount ? chosen : null,
  };
}

export type StoryPlanView = StoryPlanInput & {
  readonly bookId: string;
  /** Story pages in the outline, once its pages are made (SS-70); null before. */
  readonly pageCount: number | null;
  /** AI page ideas (SS-234), apart from the author's answers; null when there are none. */
  readonly pageIdeas: StoredPageIdeas | null;
  readonly updatedAt: Date;
};

const viewColumns = {
  bookId: storyPlan.bookId,
  structure: storyPlan.structure,
  answers: storyPlan.answers,
  pageCount: storyPlan.pageCount,
  pageIdeas: storyPlan.pageIdeas,
  updatedAt: storyPlan.updatedAt,
};

function toView(row: { bookId: string; structure: string; answers: Record<string, unknown>; pageCount: number | null; pageIdeas: unknown; updatedAt: Date }): StoryPlanView {
  // Stored plans were validated on the way in; re-check so a view never carries anything else.
  const parsed = planSchema.safeParse({ structure: row.structure, answers: row.answers });
  if (!parsed.success) throw new Error("Stored story plan doesn't match its schema");
  return { bookId: row.bookId, ...parsed.data, pageCount: row.pageCount, pageIdeas: storedPageIdeas(row.pageIdeas, row.pageCount), updatedAt: row.updatedAt };
}

/**
 * The hero in a stored plan (SS-218): the Junior hero answer, or the name on
 * the character sheet as typed words. Null when there is none yet, or when
 * the stored plan can't be read: a book list never fails over a hero.
 */
export function heroOf(structure: string, answers: unknown): StoryPlanAnswer | null {
  const parsed = planSchema.safeParse({ structure, answers });
  if (!parsed.success) return null;
  const plan = parsed.data;
  const hero: StoryPlanAnswer | undefined = plan.structure === "junior_spine" ? plan.answers.hero : { kind: "typed", text: plan.answers.character.name };
  if (hero === undefined || (hero.kind === "typed" && hero.text.trim() === "")) return null;
  return hero;
}

/** Who and where a stored plan's story is about, as the author answered it, for a page picture (SS-237). */
export interface PlanSubject {
  readonly hero: StoryPlanAnswer | null;
  readonly traits: string;
  readonly place: StoryPlanAnswer | null;
  readonly storyTypes: readonly ExplorerStoryType[];
}

/** The subject of a stored plan, or null when it can't be read: a picture never fails over a plan. */
export function planSubject(structure: string, answers: unknown): PlanSubject | null {
  const parsed = planSchema.safeParse({ structure, answers });
  if (!parsed.success) return null;
  const plan = parsed.data;
  const hero = heroOf(structure, answers);
  if (plan.structure === "junior_spine") return { hero, traits: "", place: plan.answers.place ?? null, storyTypes: [] };
  const { character, setting, storyTypes } = plan.answers;
  return { hero, traits: character.traits, place: { kind: "typed", text: setting.place }, storyTypes };
}

/** The book's story plan, or null if nobody has started it. */
export async function getStoryPlan(ctx: AccessContext, bookId: string): Promise<StoryPlanView | null> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", resource, { type: "book", id: bookId });
  const [row] = await ctx.db.select(viewColumns).from(storyPlan).where(eq(storyPlan.bookId, bookId));
  return row ? toView(row) : null;
}

/**
 * Save the whole plan (creating it on the first save). Answers are stored
 * exactly as entered: typed text isn't trimmed or changed.
 *
 * The parent board (SS-69) is parent mode only: it is saved only on a book in
 * parent mode, and saving one, or replacing a saved one while the book is in
 * parent mode, also needs `book.useParentPlanner` (the family's parent).
 */
export async function saveStoryPlan(ctx: AccessContext, bookId: string, input: StoryPlanInput): Promise<StoryPlanView> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.update", resource, { type: "book", id: bookId });
  const parsed = planSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path.join(".") || "plan"));

  const { structure, answers } = parsed.data;
  const [stored] = await ctx.db.select({ structure: storyPlan.structure }).from(storyPlan).where(eq(storyPlan.bookId, bookId));
  const [bookRow] = await ctx.db.select({ mode: book.mode }).from(book).where(eq(book.id, bookId));
  const parentMode = bookRow?.mode === "parent";
  // While the book is in parent mode, its parent board is the parent's. Once
  // the parent moves the book out of parent mode (`setBookMode`), the planner
  // opens the saved board as an Explorer board, and whoever may change the
  // book saves it as one.
  if (structure === "parent_board" || (parentMode && stored?.structure === "parent_board")) {
    await authorize(ctx, "book.useParentPlanner", resource, { type: "book", id: bookId });
  }
  if (structure === "parent_board" && !parentMode) throw new InvalidInputError("structure");

  const now = new Date();
  const [rows] = await ctx.db.batch([
    ctx.db
      .insert(storyPlan)
      .values({ bookId, structure, answers, updatedAt: now })
      .onConflictDoUpdate({ target: storyPlan.bookId, set: { structure, answers, updatedAt: now } })
      .returning(viewColumns),
    ctx.db.update(book).set({ lastEditedAt: now }).where(eq(book.id, bookId)),
  ]);
  const [row] = rows;
  if (!row) throw new Error("Story plan upsert returned nothing");
  return toView(row);
}
