import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  createBook,
  createOutlinePages,
  getStorylinesSource,
  getStoryPlan,
  InvalidInputError,
  saveStoryPlan,
  type AccessContext,
  type Database,
} from "../../src/access";
import { aiUseLog, auditLog, childProfile, moderationFlag, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// AI storylines (SS-239), against a local D1: whoever may change the book's
// plan and use AI on it, with VPC and ai_features consent. Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const answers = {
  character: { name: "Pip teh dragon", traits: "", wants: "" },
  setting: { place: "a cave", when: "" },
  storyTypes: ["funny" as const],
  board: { beginning: [{ id: "c1", text: "Pip loses his roar", ai: true as const }], middle: [], end: [{ id: "c2", text: "cake" }] },
};
let kidBook: string;
const source = (actor: Actor, bookId = kidBook) => getStorylinesSource(as(actor), { bookId });
const setLevel = (aiLevel: "off" | "light" | "full") => db.update(childProfile).set({ aiLevel }).where(eq(childProfile.id, ids.childA));

async function denied(run: () => Promise<unknown>, reason: string) {
  const error = await run().catch((e: unknown) => e);
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
}

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
  await grant(db, ids.famA, ["ai_features"], ids.parentA);
  await grant(db, ids.famB, ["ai_features"], ids.parentB);
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await setLevel("full");
  kidBook = (await createBook(as(actors.childA), ids.famA, { title: "", mode: "kid" })).id;
});

describe("storylines: allowed", () => {
  it.each([
    ["the child writing the book", actors.childA],
    ["the family's parent", actors.parentA],
  ])("%s gets the plan and the level, before and after the pages are made", async (_, actor) => {
    expect(await source(actor)).toMatchObject({ aiLevel: "full", pageId: null, plan: null, parentMode: false });
    await saveStoryPlan(as(actors.childA), kidBook, { structure: "explorer_board", answers });
    await createOutlinePages(as(actors.childA), kidBook, 12);
    const [first] = await db.select({ id: page.id }).from(page).where(and(eq(page.bookId, kidBook), eq(page.position, 0)));
    expect(await source(actor)).toMatchObject({ aiLevel: "full", scope: { familyId: ids.famA, bookId: kidBook }, pageId: first?.id, plan: { answers } });
  });

  it("the child's own level counts before there is a page to credit", async () => {
    for (const level of ["off", "light"] as const) {
      await setLevel(level);
      expect((await source(actors.childA)).aiLevel).toBe(level);
    }
  });

  it("a card keeps its AI mark in the saved plan, and only `true` is one", async () => {
    await saveStoryPlan(as(actors.childA), kidBook, { structure: "explorer_board", answers });
    expect((await getStoryPlan(as(actors.childA), kidBook))?.answers).toEqual(answers);
    const bad = { ...answers, board: { ...answers.board, end: [{ id: "c2", text: "cake", ai: "yes" as unknown as true }] } };
    await expect(saveStoryPlan(as(actors.childA), kidBook, { structure: "explorer_board", answers: bad })).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe("storylines: denied", () => {
  it("cross-family parents and children, a sibling who isn't making the book, staff and jobs, with or without pages", async () => {
    for (let pages = 0; pages < 2; pages++) {
      await denied(() => source(actors.parentC), "outside_family");
      await denied(() => source(actors.childB), "outside_family");
      await denied(() => source(actors.siblingA), "not_a_contributor");
      await denied(() => source(admin), "staff_not_allowed");
      await expect(source(retentionJob)).rejects.toBeInstanceOf(AccessDeniedError);
      if (pages === 0) await createOutlinePages(as(actors.childA), kidBook, 12);
    }
  });

  it("without the family's ai_features consent, with or without pages", async () => {
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    try {
      await denied(() => source(actors.childA), "consent_required");
      await createOutlinePages(as(actors.childA), kidBook, 12);
      await denied(() => source(actors.childA), "consent_required");
    } finally {
      await grant(db, ids.famA, ["ai_features"], ids.parentA);
    }
  });

  it("a parent-mode book is the parent's: a child gets no source", async () => {
    const book = (await createBook(as(actors.parentA), ids.famA, { title: "", mode: "parent" })).id;
    expect(await source(actors.parentA, book)).toMatchObject({ parentMode: true, pageId: null });
    await expect(source(actors.childA, book)).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("a missing book looks like any denial and is audited; a bad ID is refused", async () => {
    await denied(() => source(actors.parentA, "book-missing"), "not_found");
    expect((await db.select().from(auditLog).where(and(eq(auditLog.action, "authz.denied"), eq(auditLog.resourceId, "book-missing")))).length).toBeGreaterThan(0);
    await expect(source(actors.parentA, "")).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe("storylines in D1 (migration 0043)", () => {
  it("the AI-use log and the moderation flags take the feature", async () => {
    await createOutlinePages(as(actors.childA), kidBook, 12);
    const [first] = await db.select({ id: page.id }).from(page).where(and(eq(page.bookId, kidBook), eq(page.position, 0)));
    const at = { familyId: ids.famA, bookId: kidBook, pageId: first?.id ?? "" };
    await db.insert(aiUseLog).values({ ...at, actorType: "parent", childProfileId: null, feature: "storylines", provider: "synthetic", model: "synthetic", occurredAt: new Date() });
    await db.insert(moderationFlag).values({ ...at, source: "ai_output", category: "profanity", aiFeature: "storylines" });
    expect(await db.select({ feature: aiUseLog.feature }).from(aiUseLog)).toEqual([{ feature: "storylines" }]);
  });
});
