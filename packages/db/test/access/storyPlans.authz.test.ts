import type { Actor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  explorerStoryTypes,
  getStoryPlan,
  InvalidInputError,
  parentTemplates,
  saveStoryPlan,
  type AccessContext,
  type Database,
  type StoryPlanInput,
} from "../../src/access";
import { heroOf } from "../../src/access/storyPlans";
import { auditLog, book, storyPlan } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// Story plans (SS-67), against a local D1: read as `book.read`, saved as
// `book.update`, answers kept exactly as entered. Synthetic answers only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const admin: Actor = { kind: "admin", staffId: "staff-1" };

const plan: StoryPlanInput = {
  structure: "junior_spine",
  answers: {
    hero: { kind: "typed", text: "  Pip teh dragon!! " },
    place: { kind: "choice", choiceId: "cave" },
  },
};

const auditCount = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;
const storedPlans = () => db.select().from(storyPlan);

async function expectDenied(run: () => Promise<unknown>, reason: string) {
  const before = await auditCount();
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
  expect(await auditCount()).toBe(before + 1);
}

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(storyPlan);
});

describe("saveStoryPlan", () => {
  it("lets the child who is writing the book save the plan, exactly as entered", async () => {
    const saved = await saveStoryPlan(as(actors.childA), ids.bookA, plan);
    expect(saved).toMatchObject({ bookId: ids.bookA, structure: "junior_spine", answers: plan.answers });
    expect((await storedPlans())[0]?.answers).toEqual(plan.answers);
  });

  it("updates the one plan per book and marks the book as edited", async () => {
    const before = (await db.select({ at: book.lastEditedAt }).from(book).where(eq(book.id, ids.bookA)))[0]?.at;
    await saveStoryPlan(as(actors.childA), ids.bookA, plan);
    const changed = { ...plan, answers: { ...plan.answers, problem: { kind: "choice", choiceId: "storm" } } } as const;
    await saveStoryPlan(as(actors.parentA), ids.bookA, changed);
    const rows = await storedPlans();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.answers).toEqual(changed.answers);
    const after = (await db.select({ at: book.lastEditedAt }).from(book).where(eq(book.id, ids.bookA)))[0]?.at;
    expect(after && before && after.getTime() >= before.getTime()).toBe(true);
  });

  it("refuses an unknown structure, a malformed answer or an over-long one, saving nothing", async () => {
    const bad: unknown[] = [
      { structure: "write_it_for_me", answers: {} },
      { structure: "junior_spine", answers: { hero: { kind: "typed" } } },
      { structure: "junior_spine", answers: { hero: { kind: "typed", text: "x".repeat(501) } } },
      { structure: "junior_spine", answers: { hero: { kind: "choice", choiceId: "" } } },
      { structure: "junior_spine", answers: {}, extra: true },
    ];
    for (const input of bad) {
      await expect(saveStoryPlan(as(actors.childA), ids.bookA, input as StoryPlanInput)).rejects.toBeInstanceOf(InvalidInputError);
    }
    expect(await storedPlans()).toHaveLength(0);
  });

  it("denies other families, children who aren't writing the book, staff and missing books, saving nothing", async () => {
    await expectDenied(() => saveStoryPlan(as(actors.parentC), ids.bookA, plan), "outside_family");
    await expectDenied(() => saveStoryPlan(as(actors.childB), ids.bookA, plan), "outside_family");
    await expectDenied(() => saveStoryPlan(as(actors.siblingA), ids.bookA, plan), "not_a_contributor");
    await expectDenied(() => saveStoryPlan(as(admin), ids.bookA, plan), "staff_not_allowed");
    await expectDenied(() => saveStoryPlan(as(actors.parentA), "no-such-book", plan), "not_found");
    expect(await storedPlans()).toHaveLength(0);
  });

  it("denies the family's own child once parental consent is withdrawn", async () => {
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expectDenied(() => saveStoryPlan(as(actors.childA), ids.bookA, plan), "consent_required");
      await expectDenied(() => getStoryPlan(as(actors.childA), ids.bookA), "consent_required");
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
    expect(await storedPlans()).toHaveLength(0);
  });
});

describe("saveStoryPlan: the Explorer board (SS-68)", () => {
  const card = (id: string, text: string) => ({ id, text });
  const board: StoryPlanInput = {
    structure: "explorer_board",
    answers: {
      character: { name: " Nell Hraper ", traits: "brave, nosy", wants: "find the keeper" },
      setting: { place: "a lighthouse", when: "a stormy night" },
      storyTypes: ["mystery", "superhero"],
      board: { beginning: [card("c1", "The light goes dark")], middle: [card("c2", "A torn map"), card("c3", "The ferry captain")], end: [] },
    },
  };

  it("saves the board exactly as entered and reads it back", async () => {
    expect(await saveStoryPlan(as(actors.childA), ids.bookA, board)).toMatchObject({ structure: "explorer_board", answers: board.answers });
    expect(await getStoryPlan(as(actors.parentA), ids.bookA)).toMatchObject({ structure: "explorer_board", answers: board.answers });
  });

  it("saves every story type, including those from SS-133 and SS-226", async () => {
    const a = board.answers as Extract<StoryPlanInput, { structure: "explorer_board" }>["answers"];
    for (const storyType of explorerStoryTypes) {
      const saved = await saveStoryPlan(as(actors.childA), ids.bookA, { structure: "explorer_board", answers: { ...a, storyTypes: [storyType] } });
      expect(saved).toMatchObject({ structure: "explorer_board", answers: { storyTypes: [storyType] } });
    }
    expect(explorerStoryTypes).toEqual(expect.arrayContaining(["fairy_tale", "funny", "animal_tale", "big_feelings", "valuable_lesson", "superhero", "supervillain"]));
    // And all of them together (SS-226).
    expect(await saveStoryPlan(as(actors.childA), ids.bookA, { structure: "explorer_board", answers: { ...a, storyTypes: [...explorerStoryTypes] } })).toMatchObject({
      answers: { storyTypes: [...explorerStoryTypes] },
    });
  });

  it("reads a board saved with one story type (before SS-226) as a list, on either board", async () => {
    const { character, setting, board: columns } = board.answers as Extract<StoryPlanInput, { structure: "explorer_board" }>["answers"];
    const old = { character, setting, board: columns };
    await saveStoryPlan(as(actors.childA), ids.bookA, board);
    for (const [storyType, storyTypes] of [["mystery", ["mystery"]], [null, []]] as const) {
      await db.update(storyPlan).set({ answers: { ...old, storyType } }).where(eq(storyPlan.bookId, ids.bookA));
      expect((await getStoryPlan(as(actors.parentA), ids.bookA))?.answers).toEqual({ ...old, storyTypes });
      expect(heroOf("explorer_board", { ...old, storyType })).toEqual({ kind: "typed", text: " Nell Hraper " });
      expect(heroOf("parent_board", { ...old, storyType, template: "bedtime" })).toEqual({ kind: "typed", text: " Nell Hraper " });
    }
  });

  it("refuses a malformed board, saving nothing", async () => {
    const a = board.answers as Extract<StoryPlanInput, { structure: "explorer_board" }>["answers"];
    const bad: unknown[] = [
      { structure: "explorer_board", answers: { ...a, storyTypes: ["write_my_book"] } },
      { structure: "explorer_board", answers: { ...a, storyTypes: ["mystery", "mystery"] } },
      { structure: "explorer_board", answers: { ...a, board: { ...a.board, middle: [card("same", "x"), card("same", "y")] } } },
      { structure: "explorer_board", answers: { ...a, board: { ...a.board, end: Array.from({ length: 13 }, (_, i) => card(`c${i}`, "x")) } } },
      { structure: "explorer_board", answers: { ...a, board: { ...a.board, end: [card("c9", "x".repeat(201))] } } },
      { structure: "explorer_board", answers: { ...a, character: { ...a.character, photo: "x" } } },
      { structure: "explorer_board", answers: { hero: { kind: "typed", text: "Pip" } } },
      { structure: "junior_spine", answers: a },
    ];
    for (const input of bad) {
      await expect(saveStoryPlan(as(actors.childA), ids.bookA, input as StoryPlanInput)).rejects.toBeInstanceOf(InvalidInputError);
    }
    expect(await storedPlans()).toHaveLength(0);
  });

  it("denies other families and a child who isn't writing the book", async () => {
    await expectDenied(() => saveStoryPlan(as(actors.parentC), ids.bookA, board), "outside_family");
    await expectDenied(() => saveStoryPlan(as(actors.siblingA), ids.bookA, board), "not_a_contributor");
    expect(await storedPlans()).toHaveLength(0);
  });
});

describe("saveStoryPlan: the parent board with templates (SS-69)", () => {
  const parentBoard: StoryPlanInput = {
    structure: "parent_board",
    answers: {
      character: { name: "Sam", traits: "sleepy, curious", wants: "one more story" },
      setting: { place: "a cosy bedroom", when: "bedtime" },
      storyTypes: [],
      template: "bedtime",
      board: { beginning: [{ id: "p1", text: "Pyjamas on" }], middle: [], end: [] },
    },
  };

  it("lets the family's parent save it on a parent-mode book, exactly as entered", async () => {
    expect(await saveStoryPlan(as(actors.parentA), ids.bookA2, parentBoard)).toMatchObject({ structure: "parent_board", answers: parentBoard.answers });
    expect(await getStoryPlan(as(actors.parentA), ids.bookA2)).toMatchObject({ structure: "parent_board", answers: parentBoard.answers });
  });

  it("saves every template, including the four from SS-133", async () => {
    const a = parentBoard.answers as Extract<StoryPlanInput, { structure: "parent_board" }>["answers"];
    for (const template of parentTemplates) {
      const saved = await saveStoryPlan(as(actors.parentA), ids.bookA2, { structure: "parent_board", answers: { ...a, template } });
      expect(saved).toMatchObject({ structure: "parent_board", answers: { template } });
    }
    expect(parentTemplates).toEqual(expect.arrayContaining(["birthday", "big_first", "family_trip", "our_pet"]));
  });

  it("refuses it on a book that isn't in parent mode, saving nothing", async () => {
    await expect(saveStoryPlan(as(actors.parentA), ids.bookA, parentBoard)).rejects.toBeInstanceOf(InvalidInputError);
    expect(await storedPlans()).toHaveLength(0);
  });

  it("refuses an unknown template or a template on the Explorer board", async () => {
    const a = parentBoard.answers as Extract<StoryPlanInput, { structure: "parent_board" }>["answers"];
    const bad: unknown[] = [
      { structure: "parent_board", answers: { ...a, template: "write_the_whole_book" } },
      { structure: "parent_board", answers: { ...a, template: undefined } },
      { structure: "explorer_board", answers: a },
    ];
    for (const input of bad) {
      await expect(saveStoryPlan(as(actors.parentA), ids.bookA2, input as StoryPlanInput)).rejects.toBeInstanceOf(InvalidInputError);
    }
    expect(await storedPlans()).toHaveLength(0);
  });

  it("is parent mode only: a child writing the book (or a co-author) can't save it, nor replace a saved one", async () => {
    // Child A is a writer on book A (co-authored); put book A in parent mode for this case.
    await db.update(book).set({ mode: "parent" }).where(eq(book.id, ids.bookA));
    try {
      await expectDenied(() => saveStoryPlan(as(actors.childA), ids.bookA, parentBoard), "child_not_allowed");
      await expectDenied(() => saveStoryPlan(as(actors.coAuthorB), ids.bookA, parentBoard), "co_author_not_allowed");
      await saveStoryPlan(as(actors.parentA), ids.bookA, parentBoard);
      await expectDenied(() => saveStoryPlan(as(actors.childA), ids.bookA, plan), "child_not_allowed");
      expect((await storedPlans())[0]?.structure).toBe("parent_board");
      // The child may still read it, as the book.
      expect(await getStoryPlan(as(actors.childA), ids.bookA)).toMatchObject({ structure: "parent_board" });
    } finally {
      await db.update(book).set({ mode: "co" }).where(eq(book.id, ids.bookA));
    }
  });

  it("doesn't strand a saved parent board when the book leaves parent mode: it is saved on as an Explorer board", async () => {
    await db.update(book).set({ mode: "parent" }).where(eq(book.id, ids.bookA));
    try {
      await saveStoryPlan(as(actors.parentA), ids.bookA, parentBoard);
    } finally {
      await db.update(book).set({ mode: "co" }).where(eq(book.id, ids.bookA));
    }
    // A parent board can't be saved on a family book…
    await expect(saveStoryPlan(as(actors.parentA), ids.bookA, parentBoard)).rejects.toBeInstanceOf(InvalidInputError);
    // …but the board, as an Explorer board, can: by the parent or the child writing the book.
    const { character, setting, storyTypes, board } = parentBoard.answers as Extract<StoryPlanInput, { structure: "parent_board" }>["answers"];
    const answers = { character, setting, storyTypes, board };
    const explorer: StoryPlanInput = { structure: "explorer_board", answers };
    expect(await saveStoryPlan(as(actors.parentA), ids.bookA, explorer)).toMatchObject({ structure: "explorer_board" });
    await db.update(storyPlan).set({ structure: "parent_board", answers: parentBoard.answers }).where(eq(storyPlan.bookId, ids.bookA));
    expect(await saveStoryPlan(as(actors.childA), ids.bookA, explorer)).toMatchObject({ structure: "explorer_board", answers });
  });

  it("denies other families and the parent without consent", async () => {
    await expectDenied(() => saveStoryPlan(as(actors.parentC), ids.bookA2, parentBoard), "outside_family");
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expectDenied(() => saveStoryPlan(as(actors.parentA), ids.bookA2, parentBoard), "consent_required");
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
    expect(await storedPlans()).toHaveLength(0);
  });
});

describe("getStoryPlan", () => {
  it("returns null before anyone starts the plan, then the saved plan to the family", async () => {
    expect(await getStoryPlan(as(actors.childA), ids.bookA)).toBeNull();
    await saveStoryPlan(as(actors.childA), ids.bookA, plan);
    expect(await getStoryPlan(as(actors.parentA), ids.bookA)).toMatchObject({ answers: plan.answers });
    expect(await getStoryPlan(as(actors.childA), ids.bookA)).toMatchObject({ structure: "junior_spine" });
  });

  it("denies other families, staff and missing books", async () => {
    await saveStoryPlan(as(actors.childA), ids.bookA, plan);
    await expectDenied(() => getStoryPlan(as(actors.parentC), ids.bookA), "outside_family");
    await expectDenied(() => getStoryPlan(as(actors.childB), ids.bookA), "outside_family");
    await expectDenied(() => getStoryPlan(as(admin), ids.bookA), "staff_not_allowed");
    await expectDenied(() => getStoryPlan(as(actors.parentA), "no-such-book"), "not_found");
  });
});
