"use server";

import { AccessDeniedError, InvalidInputError, createBook, createOutlinePages, saveStoryPlan, upgradeBoardAnswers } from "@storybook-studio/db/access";
import { storyPageCounts } from "@storybook-studio/book-layout";
import type { Actor } from "@storybook-studio/policy";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { boardColumns, MAX_BOARD_CARDS, MAX_CARD_TEXT, MAX_FIELD_TEXT, storyTypes } from "./explorer-plan";
import { parentTemplates } from "./parent-plan";
import { juniorSteps, maxTypedAnswerLength } from "./story-plan";

// Server actions for the story planner (SS-67, SS-68, SS-69): start a new book from
// the kid home, save the plan (the Junior spine, the Explorer board or the
// parent board with its template) as the
// child answers, and make the book's pages from it (SS-70). The actor is the verified
// session (the kid-mode child first, else the parent), never the request.
// The data-access layer checks the policy (the book is the family's, the
// actor may change it, VPC) and keeps typed answers exactly as entered.
// Refusals come back as one generic outcome; nothing is logged but the error name.

const answerInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("choice"), choiceId: z.string().min(1).max(64) }).strict(),
  z.object({ kind: z.literal("typed"), text: z.string().max(maxTypedAnswerLength) }).strict(),
]);

const field = z.string().max(MAX_FIELD_TEXT);
const cards = z.array(z.object({ id: z.string().min(1).max(64), text: z.string().max(MAX_CARD_TEXT), ai: z.literal(true).optional() }).strict()).max(MAX_BOARD_CARDS);

const boardAnswers = z
  .object({
    character: z.object({ name: field, traits: field, wants: field }).strict(),
    setting: z.object({ place: field, when: field }).strict(),
    storyTypes: z.array(z.enum(storyTypes)).max(storyTypes.length),
    board: z.object(Object.fromEntries(boardColumns.map((c) => [c, cards])) as Record<(typeof boardColumns)[number], typeof cards>).strict(),
  })
  .strict();

// A planner page opened before SS-226 still sends one `storyType`: its autosave is upgraded, not refused.
const saveInput = z
  .object({
    bookId: z.string().min(1).max(64),
    plan: z.discriminatedUnion("structure", [
      z.object({ structure: z.literal("junior_spine"), answers: z.partialRecord(z.enum(juniorSteps), answerInput) }).strict(),
      z.object({ structure: z.literal("explorer_board"), answers: z.preprocess(upgradeBoardAnswers, boardAnswers) }).strict(),
      // Parent mode (SS-69): the data-access layer saves it only for the family's parent, on a parent-mode book.
      z.object({ structure: z.literal("parent_board"), answers: z.preprocess(upgradeBoardAnswers, boardAnswers.extend({ template: z.enum(parentTemplates).nullable() }).strict()) }).strict(),
    ]),
  })
  .strict();

export type SavePlanResult = { readonly ok: true } | { readonly ok: false; readonly reason: "signed_out" | "failed" };

async function sessionActor(): Promise<Actor | null> {
  return (await currentChild()) ?? (await currentParent());
}

/** Start a new book for the signed-in child (or parent) and open its planner. */
export async function startStoryAction(): Promise<void> {
  const actor = await sessionActor();
  if (!actor || (actor.kind !== "child" && actor.kind !== "parent")) redirect("/kids");
  const { db } = await getBindings();
  let bookId: string;
  try {
    const book = await createBook({ db, actor }, actor.familyId, { title: "", mode: actor.kind === "child" ? "kid" : "parent" });
    bookId = book.id;
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
      serverLog.log("warn", "story_plan.start_refused", { error: errorName(error) });
      redirect(actor.kind === "child" ? "/kids/home" : "/");
    }
    throw error;
  }
  redirect(`/books/${encodeURIComponent(bookId)}/plan`);
}

/** Save the book's whole story plan (autosave). */
export async function saveStoryPlanAction(input: unknown): Promise<SavePlanResult> {
  const parsed = saveInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  try {
    await saveStoryPlan({ db, actor }, parsed.data.bookId, parsed.data.plan);
    return { ok: true };
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
      serverLog.log("warn", "story_plan.save_refused", { error: errorName(error) });
      return { ok: false, reason: "failed" };
    }
    throw error;
  }
}

const pagesInput = z
  .object({
    bookId: z.string().min(1).max(64),
    storyPages: z.literal(storyPageCounts),
  })
  .strict();

export type MakePagesResult = { readonly ok: true; readonly storyPages: number } | { readonly ok: false; readonly reason: "signed_out" | "failed" };

/** Make the book's story pages from the plan (SS-70): 12, 16 or 24 empty pages. */
export async function makeOutlinePagesAction(input: unknown): Promise<MakePagesResult> {
  const parsed = pagesInput.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "failed" };
  const actor = await sessionActor();
  if (!actor) return { ok: false, reason: "signed_out" };
  const { db } = await getBindings();
  try {
    const pages = await createOutlinePages({ db, actor }, parsed.data.bookId, parsed.data.storyPages);
    return { ok: true, storyPages: pages.length };
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) {
      serverLog.log("warn", "story_plan.pages_refused", { error: errorName(error) });
      return { ok: false, reason: "failed" };
    }
    throw error;
  }
}
