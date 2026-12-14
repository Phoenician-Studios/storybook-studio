import { eq } from "drizzle-orm";
import { z } from "zod";
import { book, storyPlan } from "../schema";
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

/** Plan structures the planner can save. Explorer structures come with SS-68. */
export const storyPlanStructures = ["junior_spine"] as const;
export type StoryPlanStructure = (typeof storyPlanStructures)[number];

export const maxAnswerTextLength = 500;
const maxAnswers = 20;

const answerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("choice"), choiceId: z.string().min(1).max(64) }).strict(),
  z.object({ kind: z.literal("typed"), text: z.string().max(maxAnswerTextLength) }).strict(),
]);

const planSchema = z
  .object({
    structure: z.enum(storyPlanStructures),
    answers: z
      .record(z.string().min(1).max(40), answerSchema)
      .refine((answers) => Object.keys(answers).length <= maxAnswers, "too many answers"),
  })
  .strict();

export type StoryPlanAnswer = z.infer<typeof answerSchema>;

export interface StoryPlanInput {
  readonly structure: StoryPlanStructure;
  readonly answers: Readonly<Record<string, StoryPlanAnswer>>;
}

export interface StoryPlanView extends StoryPlanInput {
  readonly bookId: string;
  /** Story pages in the outline, once its pages are made (SS-70); null before. */
  readonly pageCount: number | null;
  readonly updatedAt: Date;
}

const viewColumns = {
  bookId: storyPlan.bookId,
  structure: storyPlan.structure,
  answers: storyPlan.answers,
  pageCount: storyPlan.pageCount,
  updatedAt: storyPlan.updatedAt,
};

function toView(row: { bookId: string; structure: string; answers: Record<string, unknown>; pageCount: number | null; updatedAt: Date }): StoryPlanView {
  // Stored plans were validated on the way in; re-check so a view never carries anything else.
  const parsed = planSchema.safeParse({ structure: row.structure, answers: row.answers });
  if (!parsed.success) throw new Error("Stored story plan doesn't match its schema");
  return { bookId: row.bookId, ...parsed.data, pageCount: row.pageCount, updatedAt: row.updatedAt };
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
 */
export async function saveStoryPlan(ctx: AccessContext, bookId: string, input: StoryPlanInput): Promise<StoryPlanView> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.update", resource, { type: "book", id: bookId });
  const parsed = planSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path[0] ?? "plan"));

  const now = new Date();
  const { structure, answers } = parsed.data;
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
