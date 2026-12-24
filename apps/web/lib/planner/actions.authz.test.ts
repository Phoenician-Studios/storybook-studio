import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the story-planner server actions (SS-67). The actor
// always comes from the verified session (the kid-mode child first, else the
// parent), never from the input; the data-access layer decides (own family,
// may change the book, VPC) and is tested against a local D1 in
// packages/db/test/access/storyPlans.authz.test.ts. Refusals come back as one
// generic outcome. Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const createBook = vi.fn();
const saveStoryPlan = vi.fn();
const createOutlinePages = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  createBook: (...args: unknown[]) => createBook(...args),
  saveStoryPlan: (...args: unknown[]) => saveStoryPlan(...args),
  createOutlinePages: (...args: unknown[]) => createOutlinePages(...args),
}));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { makeOutlinePagesAction, saveStoryPlanAction, startStoryAction } = await import("./actions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const plan = { structure: "junior_spine", answers: { hero: { kind: "typed", text: "  Pip teh dragon " }, place: { kind: "choice", choiceId: "cave" } } } as const;

async function redirectOf(run: () => Promise<unknown>): Promise<string> {
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(Redirected);
  return (error as Redirected).to;
}

beforeEach(() => {
  for (const fn of [currentChild, currentParent, createBook, saveStoryPlan, createOutlinePages, log]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
});

describe("startStoryAction", () => {
  it("allowed: the kid-mode child starts a kid book in their own family, and lands on its planner", async () => {
    currentChild.mockResolvedValue(childA);
    createBook.mockResolvedValue({ id: "book-new" });
    expect(await redirectOf(() => startStoryAction())).toBe("/books/book-new/plan");
    expect(createBook).toHaveBeenCalledWith({ db, actor: childA }, "fam-a", { title: "", mode: "kid" });
  });

  it("allowed: a parent starts a parent book", async () => {
    currentParent.mockResolvedValue(parentA);
    createBook.mockResolvedValue({ id: "book-p" });
    expect(await redirectOf(() => startStoryAction())).toBe("/books/book-p/plan");
    expect(createBook).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a", { title: "", mode: "parent" });
  });

  it("denied: no session creates nothing", async () => {
    expect(await redirectOf(() => startStoryAction())).toBe("/kids");
    expect(createBook).not.toHaveBeenCalled();
  });

  it("denied: a policy refusal (for example no consent) sends the child home, logging only the error name", async () => {
    currentChild.mockResolvedValue(childA);
    createBook.mockRejectedValue(new AccessDeniedError("consent_required"));
    expect(await redirectOf(() => startStoryAction())).toBe("/kids/home");
    expect(log).toHaveBeenCalledWith("warn", "story_plan.start_refused", { error: "AccessDeniedError" });
  });
});

describe("saveStoryPlanAction", () => {
  it("allowed: saves as the kid-mode child, answers exactly as typed", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    saveStoryPlan.mockResolvedValue({});
    expect(await saveStoryPlanAction({ bookId: "book-a", plan })).toEqual({ ok: true });
    expect(saveStoryPlan).toHaveBeenCalledWith({ db, actor: childA }, "book-a", plan);
  });

  it("denied: signed out saves nothing", async () => {
    expect(await saveStoryPlanAction({ bookId: "book-a", plan })).toEqual({ ok: false, reason: "signed_out" });
    expect(saveStoryPlan).not.toHaveBeenCalled();
  });

  it("cross-family: another family's book is refused by the policy layer and comes back generic", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    saveStoryPlan.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await saveStoryPlanAction({ bookId: "book-a", plan })).toEqual({ ok: false, reason: "failed" });
    saveStoryPlan.mockRejectedValue(new InvalidInputError("answers"));
    expect(await saveStoryPlanAction({ bookId: "book-a", plan })).toEqual({ ok: false, reason: "failed" });
  });

  it("refuses bad input before reading the session: an actor in the input, unknown steps, over-long text", async () => {
    currentChild.mockResolvedValue(childA);
    for (const input of [
      { bookId: "book-a", plan, actor: parentA },
      { bookId: "book-a", plan: { ...plan, answers: { villain: { kind: "choice", choiceId: "x" } } } },
      { bookId: "book-a", plan: { ...plan, answers: { hero: { kind: "typed", text: "x".repeat(501) } } } },
      { bookId: "", plan },
      null,
    ]) {
      expect(await saveStoryPlanAction(input)).toEqual({ ok: false, reason: "failed" });
    }
    expect(saveStoryPlan).not.toHaveBeenCalled();
  });
});

describe("saveStoryPlanAction: the Explorer board (SS-68)", () => {
  const board = {
    structure: "explorer_board",
    answers: {
      character: { name: " Nell ", traits: "", wants: "" },
      setting: { place: "", when: "" },
      storyTypes: ["mystery", "superhero"],
      board: { beginning: [{ id: "c1", text: "teh light" }], middle: [], end: [] },
    },
  } as const;

  it("allowed: saves the board exactly as typed, as the session's child", async () => {
    currentChild.mockResolvedValue(childA);
    saveStoryPlan.mockResolvedValue({});
    expect(await saveStoryPlanAction({ bookId: "book-a", plan: board })).toEqual({ ok: true });
    expect(saveStoryPlan).toHaveBeenCalledWith({ db, actor: childA }, "book-a", board);
  });

  it("allowed: a page opened before SS-226 sends one story type, saved as a list", async () => {
    currentChild.mockResolvedValue(childA);
    saveStoryPlan.mockResolvedValue({});
    const { character, setting, board: columns } = board.answers;
    const old = { character, setting, board: columns };
    expect(await saveStoryPlanAction({ bookId: "book-a", plan: { ...board, answers: { ...old, storyType: "mystery" } } })).toEqual({ ok: true });
    expect(saveStoryPlan).toHaveBeenCalledWith({ db, actor: childA }, "book-a", { ...board, answers: { ...old, storyTypes: ["mystery"] } });
  });

  it("refuses a malformed board before reading the session", async () => {
    for (const answers of [
      { ...board.answers, storyTypes: ["write_my_book"] },
      { ...board.answers, board: { ...board.answers.board, end: Array.from({ length: 13 }, (_, i) => ({ id: `e${i}`, text: "" })) } },
      { ...board.answers, character: { ...board.answers.character, school: "x" } },
    ]) {
      expect(await saveStoryPlanAction({ bookId: "book-a", plan: { structure: "explorer_board", answers } })).toEqual({ ok: false, reason: "failed" });
    }
    expect(currentChild).not.toHaveBeenCalled();
  });
});

describe("saveStoryPlanAction: the parent board with templates (SS-69)", () => {
  const parentBoard = {
    structure: "parent_board",
    answers: {
      character: { name: "Sam", traits: "", wants: "" },
      setting: { place: "", when: "" },
      storyTypes: [],
      template: "new_sibling",
      board: { beginning: [], middle: [], end: [] },
    },
  } as const;

  it("allowed: saves the parent's board as the session's parent", async () => {
    currentParent.mockResolvedValue(parentA);
    saveStoryPlan.mockResolvedValue({});
    expect(await saveStoryPlanAction({ bookId: "book-p", plan: parentBoard })).toEqual({ ok: true });
    expect(saveStoryPlan).toHaveBeenCalledWith({ db, actor: parentA }, "book-p", parentBoard);
  });

  it("denied: a child is refused by the policy layer (parent mode only) and it comes back generic", async () => {
    currentChild.mockResolvedValue(childA);
    saveStoryPlan.mockRejectedValue(new AccessDeniedError("child_not_allowed"));
    expect(await saveStoryPlanAction({ bookId: "book-p", plan: parentBoard })).toEqual({ ok: false, reason: "failed" });
    expect(saveStoryPlan).toHaveBeenCalledWith({ db, actor: childA }, "book-p", parentBoard);
  });

  it("cross-family: another family's parent is refused generically", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    saveStoryPlan.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await saveStoryPlanAction({ bookId: "book-p", plan: parentBoard })).toEqual({ ok: false, reason: "failed" });
  });

  it("refuses an unknown template, or a template on the Explorer board, before reading the session", async () => {
    for (const plan of [
      { ...parentBoard, answers: { ...parentBoard.answers, template: "write_the_whole_book" } },
      { structure: "explorer_board", answers: parentBoard.answers },
      { structure: "parent_board", answers: { ...parentBoard.answers, template: undefined } },
    ]) {
      expect(await saveStoryPlanAction({ bookId: "book-p", plan })).toEqual({ ok: false, reason: "failed" });
    }
    expect(currentParent).not.toHaveBeenCalled();
  });
});

describe("makeOutlinePagesAction", () => {
  it("allowed: makes the pages as the kid-mode child", async () => {
    currentChild.mockResolvedValue(childA);
    createOutlinePages.mockResolvedValue(Array.from({ length: 16 }, (_, i) => ({ id: `p${i}` })));
    expect(await makeOutlinePagesAction({ bookId: "book-a", storyPages: 16 })).toEqual({ ok: true, storyPages: 16 });
    expect(createOutlinePages).toHaveBeenCalledWith({ db, actor: childA }, "book-a", 16);
  });

  it("denied: signed out makes nothing", async () => {
    expect(await makeOutlinePagesAction({ bookId: "book-a", storyPages: 12 })).toEqual({ ok: false, reason: "signed_out" });
    expect(createOutlinePages).not.toHaveBeenCalled();
  });

  it("cross-family, or a book that already has pages: generic failure", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    createOutlinePages.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await makeOutlinePagesAction({ bookId: "book-a", storyPages: 12 })).toEqual({ ok: false, reason: "failed" });
    createOutlinePages.mockRejectedValue(new InvalidInputError("pages_exist"));
    expect(await makeOutlinePagesAction({ bookId: "book-a", storyPages: 12 })).toEqual({ ok: false, reason: "failed" });
  });

  it("refuses a length that isn't 12, 16 or 24 before reading the session", async () => {
    for (const storyPages of [0, 20, 32, "16"]) {
      expect(await makeOutlinePagesAction({ bookId: "book-a", storyPages })).toEqual({ ok: false, reason: "failed" });
    }
    expect(currentChild).not.toHaveBeenCalled();
  });
});
