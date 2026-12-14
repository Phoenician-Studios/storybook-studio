import type { Actor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, getStoryPlan, InvalidInputError, saveStoryPlan, type AccessContext, type Database, type StoryPlanInput } from "../../src/access";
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
}, 60_000);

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
