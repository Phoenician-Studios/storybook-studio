import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  addStoryDraftPage,
  createBook,
  createOutlinePages,
  getBookAiState,
  getBookCredits,
  getStoryDraftSource,
  InvalidInputError,
  getPageDraftState,
  listPageVersions,
  recordAiUse,
  recordDraftKept,
  restorePageVersion,
  saveStoryPlan,
  undoStoryDraftPage,
  updatePageText,
  type AccessContext,
  type Database,
} from "../../src/access";
import { draftKeepWindowMs } from "../../src/access/draftAccess";
import { aiUseLog, book, contributor, moderationFlag, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// Authorization tests for parent-mode story drafts (SS-238), against a local
// D1: the family's parent, on a parent-mode book made from a story plan.
// Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
let bookId: string;
let pageIds: string[];
const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const answers = {
  template: "bedtime" as const,
  character: { name: "Olo", traits: "", wants: "" },
  setting: { place: "", when: "" },
  storyTypes: [],
  board: { beginning: [{ id: "c1", text: "Olo is awake" }], middle: [], end: [] },
};

const idOf = (position: number) => pageIds[position] ?? "";
const textOf = async (id: string) => (await db.select({ text: page.text }).from(page).where(eq(page.id, id)))[0]?.text;
const draftLogged = (occurredAt = new Date()) => recordAiUse(as(actors.parentA), { pageId: idOf(0), feature: "story_draft", provider: "anthropic", model: "synthetic-1", occurredAt });
const loggedOn = (pageId: string) => db.select({ provider: aiUseLog.provider, model: aiUseLog.model }).from(aiUseLog).where(and(eq(aiUseLog.pageId, pageId), eq(aiUseLog.feature, "draft_kept")));

async function denied(call: Promise<unknown>, reason?: string) {
  const error = await call.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(AccessDeniedError);
  if (reason !== undefined) expect((error as AccessDeniedError).reason).toBe(reason);
}

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
  await grant(db, ids.famA, ["ai_features"], ids.parentA);
  await grant(db, ids.famB, ["ai_features"], ids.parentB);
  bookId = (await createBook(as(actors.parentA), ids.famA, { title: "", mode: "parent" })).id;
});

beforeEach(async () => {
  await db.delete(page).where(eq(page.bookId, bookId));
  await db.delete(aiUseLog).where(eq(aiUseLog.bookId, bookId));
  await saveStoryPlan(as(actors.parentA), bookId, { structure: "parent_board", answers });
  await createOutlinePages(as(actors.parentA), bookId, 12);
  pageIds = (await db.select({ id: page.id }).from(page).where(eq(page.bookId, bookId)).orderBy(page.position)).map((p) => p.id);
});

afterAll(async () => {
  await dispose();
});

describe("getStoryDraftSource", () => {
  it("gives the family's parent the plan and every page's words, in order", async () => {
    await updatePageText(as(actors.parentA), idOf(2), "Olo blinked.");
    const source = await getStoryDraftSource(as(actors.parentA), { bookId });
    expect(source).toMatchObject({ scope: { familyId: ids.famA, bookId, childProfileId: null }, pageId: idOf(0), plan: { structure: "parent_board", pageCount: 12 } });
    expect(source.pages).toEqual(pageIds.map((id, i) => ({ id, text: i === 2 ? "Olo blinked." : "" })));
  });

  it("denies a child, a co-author, another family, staff, jobs and a missing book", async () => {
    for (const actor of [actors.childA, actors.coAuthorB, actors.parentC, actors.childB, admin, retentionJob]) await denied(getStoryDraftSource(as(actor), { bookId }));
    await denied(getStoryDraftSource(as(actors.parentA), { bookId: "book-missing" }), "not_found");
  });

  it("denies without the family's ai_features consent", async () => {
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    await denied(getStoryDraftSource(as(actors.parentA), { bookId }), "consent_required");
    await denied(addStoryDraftPage(as(actors.parentA), { pageId: idOf(1), text: "Olo flew." }), "consent_required");
    await grant(db, ids.famA, ["ai_features"], ids.parentA);
  });

  it("refuses a book with no pages or no matching plan, and a prompt", async () => {
    await expect(getStoryDraftSource(as(actors.parentA), { bookId: ids.bookA })).rejects.toEqual(new InvalidInputError("pages"));
    await db.delete(page).where(eq(page.id, idOf(11)));
    await expect(getStoryDraftSource(as(actors.parentA), { bookId })).rejects.toEqual(new InvalidInputError("pages"));
    await db.delete(page).where(eq(page.bookId, bookId));
    await expect(getStoryDraftSource(as(actors.parentA), { bookId })).rejects.toEqual(new InvalidInputError("pages"));
    await expect(getStoryDraftSource(as(actors.parentA), { bookId, prompt: "a book" } as { bookId: string })).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe("addStoryDraftPage", () => {
  it("adds the parent's version to an empty page, credited to them and logged with the draft's model", async () => {
    await draftLogged();
    expect(await addStoryDraftPage(as(actors.parentA), { pageId: idOf(1), text: "Olo flew." })).toEqual({ added: true });
    expect(await textOf(idOf(1))).toBe("Olo flew.");
    expect(await loggedOn(idOf(1))).toEqual([{ provider: "anthropic", model: "synthetic-1" }]);
    // A parent-written book keeps its own credit words (owner decision, 2026-12-24).
    expect(await getBookAiState(as(actors.parentA), bookId)).toMatchObject({ polishedWithAiHelpers: true, wordsDraftedByAi: false });
    // The page itself says so, also once the call that made the draft (logged on another page) is gone.
    await db.delete(aiUseLog).where(and(eq(aiUseLog.bookId, bookId), eq(aiUseLog.feature, "story_draft")));
    const state = await getBookAiState(as(actors.parentA), bookId);
    expect(state).toMatchObject({ polishedWithAiHelpers: true, wordsDraftedByAi: false });
    expect(state.pages.filter((p) => p.usedAiHelpers).map((p) => p.pageId)).toEqual([idOf(1)]);
  });

  it("never writes over words already on the page", async () => {
    await draftLogged();
    await updatePageText(as(actors.parentA), idOf(1), "My own words.");
    expect(await addStoryDraftPage(as(actors.parentA), { pageId: idOf(1), text: "Olo flew." })).toEqual({ added: false });
    expect(await textOf(idOf(1))).toBe("My own words.");
    expect(await loggedOn(idOf(1))).toEqual([]);
  });

  it("lets words saved from another tab during the add win", async () => {
    await draftLogged();
    // The other tab's save lands after the add has read the page, right before its write.
    const racing = new Proxy(db, {
      get(target, key) {
        if (key !== "batch") return Reflect.get(target, key) as unknown;
        return async (statements: Parameters<Database["batch"]>[0]) => {
          await db.update(page).set({ text: "Typed in another tab." }).where(eq(page.id, idOf(1)));
          return target.batch(statements);
        };
      },
    });
    expect(await addStoryDraftPage({ db: racing, actor: actors.parentA }, { pageId: idOf(1), text: "Olo flew." })).toEqual({ added: false });
    expect(await textOf(idOf(1))).toBe("Typed in another tab.");
    // Nothing of the draft is in the book, so nothing says it is.
    expect(await loggedOn(idOf(1))).toEqual([]);
  });

  it("needs a recent story draft of this book", async () => {
    await expect(addStoryDraftPage(as(actors.parentA), { pageId: idOf(1), text: "Olo flew." })).rejects.toEqual(new InvalidInputError("draft"));
    await draftLogged(new Date(Date.now() - draftKeepWindowMs - 1000));
    await expect(addStoryDraftPage(as(actors.parentA), { pageId: idOf(1), text: "Olo flew." })).rejects.toEqual(new InvalidInputError("draft"));
    expect(await textOf(idOf(1))).toBe("");
  });

  it("denies a child, a co-author, another family, staff and jobs; refuses empty words", async () => {
    await draftLogged();
    for (const actor of [actors.childA, actors.parentC, actors.childB, admin, retentionJob]) await denied(addStoryDraftPage(as(actor), { pageId: idOf(1), text: "Olo flew." }));
    await expect(addStoryDraftPage(as(actors.parentA), { pageId: idOf(1), text: "  " })).rejects.toBeInstanceOf(InvalidInputError);
    expect(await textOf(idOf(1))).toBe("");
  });
});

describe("a child's or family book (SS-240)", () => {
  let kidBook: string;
  let kidPages: string[];
  const boardAnswers = { character: answers.character, setting: answers.setting, storyTypes: answers.storyTypes, board: answers.board };
  const kidDraft = () => recordAiUse(as(actors.childA), { pageId: kidPages[0] ?? "", feature: "story_draft", provider: "anthropic", model: "synthetic-2", occurredAt: new Date() });

  beforeAll(async () => {
    kidBook = (await createBook(as(actors.childA), ids.famA, { title: "", mode: "kid" })).id;
    await saveStoryPlan(as(actors.childA), kidBook, { structure: "explorer_board", answers: boardAnswers });
    await createOutlinePages(as(actors.childA), kidBook, 12);
    kidPages = (await db.select({ id: page.id }).from(page).where(eq(page.bookId, kidBook)).orderBy(page.position)).map((p) => p.id);
  });

  it("lets the child who writes the book ask, and their parent, each as themselves", async () => {
    expect(await getStoryDraftSource(as(actors.childA), { bookId: kidBook })).toMatchObject({ scope: { familyId: ids.famA, bookId: kidBook, childProfileId: ids.childA }, parentMode: false, pageId: kidPages[0] });
    expect(await getStoryDraftSource(as(actors.parentA), { bookId: kidBook })).toMatchObject({ scope: { childProfileId: null }, parentMode: false });
  });

  it("denies a sibling, another family's child and parent, staff and jobs, in asking and adding", async () => {
    await kidDraft();
    for (const actor of [actors.siblingA, actors.childB, actors.parentC, actors.coAuthorB, admin, retentionJob]) {
      await denied(getStoryDraftSource(as(actor), { bookId: kidBook }));
      await denied(addStoryDraftPage(as(actor), { pageId: kidPages[1] ?? "", text: "Olo lit a lamp." }));
    }
    expect(await textOf(kidPages[1] ?? "")).toBe("");
  });

  it("denies a child who only draws the book", async () => {
    await db.insert(contributor).values({ bookId: kidBook, childProfileId: ids.siblingA, role: "illustrator" });
    await denied(addStoryDraftPage(as(actors.siblingA), { pageId: kidPages[1] ?? "", text: "Olo lit a lamp." }));
    await db.delete(contributor).where(and(eq(contributor.bookId, kidBook), eq(contributor.childProfileId, ids.siblingA)));
  });

  it("denies without the family's ai_features consent", async () => {
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    await denied(getStoryDraftSource(as(actors.childA), { bookId: kidBook }), "consent_required");
    await denied(addStoryDraftPage(as(actors.childA), { pageId: kidPages[1] ?? "", text: "Olo lit a lamp." }), "consent_required");
    await grant(db, ids.famA, ["ai_features"], ids.parentA);
  });

  it("a kept page is logged as the child's, and only then does the credit say 'some words drafted by AI'", async () => {
    expect(await getBookAiState(as(actors.parentA), kidBook)).toMatchObject({ wordsDraftedByAi: false });
    expect(await addStoryDraftPage(as(actors.childA), { pageId: kidPages[1] ?? "", text: "Olo lit a lamp." })).toEqual({ added: true });
    const [kept] = await db.select({ child: aiUseLog.childProfileId, model: aiUseLog.model }).from(aiUseLog).where(and(eq(aiUseLog.pageId, kidPages[1] ?? ""), eq(aiUseLog.feature, "draft_kept")));
    expect(kept).toEqual({ child: ids.childA, model: "synthetic-2" });
    const state = await getBookAiState(as(actors.parentA), kidBook);
    expect(state).toMatchObject({ wordsDraftedByAi: true, polishedWithAiHelpers: false });
    expect(state.pages.map((p) => p.wordsDraftedByAi)).toEqual(kidPages.map((_, i) => i === 1));
    expect((await getBookCredits(as(actors.parentA), kidBook)).line).toMatch(/ · some words drafted by AI$/);
    // Undone by the child (SS-248), the credit goes. A sibling who doesn't write the book can't.
    await denied(undoStoryDraftPage(as(actors.siblingA), { pageId: kidPages[1] ?? "" }));
    await undoStoryDraftPage(as(actors.childA), { pageId: kidPages[1] ?? "" });
    expect(await getBookAiState(as(actors.parentA), kidBook)).toMatchObject({ wordsDraftedByAi: false });
  });
});

describe("story_draft in D1 (migration 0044)", () => {
  it("a moderation flag accepts it, and a kept draft can't be logged directly", async () => {
    await expect(recordAiUse(as(actors.parentA), { pageId: idOf(1), feature: "draft_kept", provider: "anthropic", model: "m", occurredAt: new Date() })).rejects.toEqual(new InvalidInputError("feature"));
    await db.insert(moderationFlag).values({ familyId: ids.famA, bookId, pageId: idOf(1), source: "ai_output", category: "profanity", aiFeature: "story_draft" });
  });
});

describe("getPageDraftState (SS-247)", () => {
  it("tells whoever may read the book that AI drafted words went onto the page, and only that page", async () => {
    await draftLogged();
    await addStoryDraftPage(as(actors.parentA), { pageId: idOf(1), text: "Olo flew." });
    expect(await getPageDraftState(as(actors.parentA), idOf(1))).toEqual({ drafted: true, canUndo: true });
    // The draft call itself is logged on the first page, which got no words.
    expect(await getPageDraftState(as(actors.parentA), idOf(0))).toEqual({ drafted: false, canUndo: false });
  });

  it("a page draft added to the author's words can't be undone, and their words alone come back unlabelled", async () => {
    await updatePageText(as(actors.parentA), idOf(1), "My own words.");
    await recordAiUse(as(actors.parentA), { pageId: idOf(1), feature: "page_draft", provider: "anthropic", model: "synthetic-1", occurredAt: new Date() });
    await recordDraftKept(as(actors.parentA), { pageId: idOf(1) });
    expect(await getPageDraftState(as(actors.parentA), idOf(1))).toEqual({ drafted: true, canUndo: false });
    await expect(undoStoryDraftPage(as(actors.parentA), { pageId: idOf(1) })).rejects.toEqual(new InvalidInputError("draft"));
    expect(await textOf(idOf(1))).toBe("My own words.");
    await updatePageText(as(actors.parentA), idOf(1), "My own words. Olo flew.");
    const [own] = (await listPageVersions(as(actors.parentA), idOf(1))).versions;
    expect(own).toMatchObject({ text: "My own words.", reason: "before_ai" });
    await restorePageVersion(as(actors.parentA), idOf(1), own?.id ?? "");
    expect((await getPageDraftState(as(actors.parentA), idOf(1))).drafted).toBe(false);
  });

  it("a page draft that was asked for and skipped doesn't stop a story draft from being undone", async () => {
    await recordAiUse(as(actors.parentA), { pageId: idOf(1), feature: "page_draft", provider: "anthropic", model: "synthetic-1", occurredAt: new Date() });
    await draftLogged();
    await addStoryDraftPage(as(actors.parentA), { pageId: idOf(1), text: "Olo flew." });
    expect(await getPageDraftState(as(actors.parentA), idOf(1))).toEqual({ drafted: true, canUndo: true });
  });

  it("denies another family, jobs and a missing page, and refuses a bad ID", async () => {
    for (const actor of [actors.parentC, actors.childB, retentionJob]) await denied(getPageDraftState(as(actor), idOf(1)));
    await denied(getPageDraftState(as(actors.parentA), "page-missing"), "not_found");
    await expect(getPageDraftState(as(actors.parentA), "")).rejects.toEqual(new InvalidInputError("pageId"));
  });
});

describe("undoStoryDraftPage (SS-248)", () => {
  const fill = async (text = "Olo flew.") => {
    await draftLogged();
    await addStoryDraftPage(as(actors.parentA), { pageId: idOf(1), text });
  };
  const versions = async () => (await listPageVersions(as(actors.parentA), idOf(1))).versions;
  const creditedPages = async () => (await getBookAiState(as(actors.parentA), bookId)).pages.filter((p) => p.usedAiHelpers).map((p) => p.pageId);
  const later = () => new Promise((resolve) => setTimeout(resolve, 5));

  it("empties the page, keeps the words with the author's changes in its history, and drops the label and credit", async () => {
    await fill();
    await updatePageText(as(actors.parentA), idOf(1), "Olo flew far.");
    await undoStoryDraftPage(as(actors.parentA), { pageId: idOf(1) });
    expect(await textOf(idOf(1))).toBe("");
    expect((await versions())[0]).toMatchObject({ text: "Olo flew far.", reason: "before_restore" });
    await updatePageText(as(actors.parentA), idOf(1), "My own words.");
    expect(await getPageDraftState(as(actors.parentA), idOf(1))).toEqual({ drafted: false, canUndo: false });
    // Only the call itself still counts, on the page it is logged on.
    expect(await creditedPages()).toEqual([idOf(0)]);
    // The log of what happened stays.
    expect(await loggedOn(idOf(1))).toHaveLength(1);
    await expect(undoStoryDraftPage(as(actors.parentA), { pageId: idOf(1) })).rejects.toEqual(new InvalidInputError("draft"));
  });

  it("going back to the AI words brings their label, credit and undo back; the author's own words don't", async () => {
    await fill();
    await undoStoryDraftPage(as(actors.parentA), { pageId: idOf(1) });
    const [aiWords] = await versions();
    await later();
    await updatePageText(as(actors.parentA), idOf(1), "My own words, long enough to keep.");
    await later();
    await updatePageText(as(actors.parentA), idOf(1), "");
    const own = (await versions()).find((v) => v.text.startsWith("My own"));
    await restorePageVersion(as(actors.parentA), idOf(1), own?.id ?? "");
    expect((await getPageDraftState(as(actors.parentA), idOf(1))).drafted).toBe(false);
    await restorePageVersion(as(actors.parentA), idOf(1), aiWords?.id ?? "");
    expect(await textOf(idOf(1))).toBe("Olo flew.");
    expect(await getPageDraftState(as(actors.parentA), idOf(1))).toEqual({ drafted: true, canUndo: true });
    expect(await creditedPages()).toEqual([idOf(0), idOf(1)]);
    // And in the other direction again: the author's own words are theirs.
    await restorePageVersion(as(actors.parentA), idOf(1), own?.id ?? "");
    expect(await getPageDraftState(as(actors.parentA), idOf(1))).toEqual({ drafted: false, canUndo: false });
    expect(await creditedPages()).toEqual([idOf(0)]);
  });

  it("the same words written by the author after an undo are a version of their own, without the label", async () => {
    const text = "Olo flew over the tall dark trees.";
    await fill(text);
    await undoStoryDraftPage(as(actors.parentA), { pageId: idOf(1) });
    await later();
    await updatePageText(as(actors.parentA), idOf(1), text);
    await updatePageText(as(actors.parentA), idOf(1), "");
    const same = (await versions()).filter((v) => v.text === text);
    expect(same).toHaveLength(2);
    await restorePageVersion(as(actors.parentA), idOf(1), same[0]?.id ?? "");
    expect((await getPageDraftState(as(actors.parentA), idOf(1))).drafted).toBe(false);
    await updatePageText(as(actors.parentA), idOf(1), "");
    await restorePageVersion(as(actors.parentA), idOf(1), same[1]?.id ?? "");
    expect((await getPageDraftState(as(actors.parentA), idOf(1))).drafted).toBe(true);
  });

  it("a page draft that replaces the author's words leaves one version of them, without the label", async () => {
    const text = "My own words, long enough to keep.";
    await updatePageText(as(actors.parentA), idOf(1), text);
    await recordAiUse(as(actors.parentA), { pageId: idOf(1), feature: "page_draft", provider: "anthropic", model: "synthetic-1", occurredAt: new Date() });
    await recordDraftKept(as(actors.parentA), { pageId: idOf(1) });
    await updatePageText(as(actors.parentA), idOf(1), "Olo flew.");
    const own = (await versions()).filter((v) => v.text === text);
    expect(own).toHaveLength(1);
    await restorePageVersion(as(actors.parentA), idOf(1), own[0]?.id ?? "");
    expect((await getPageDraftState(as(actors.parentA), idOf(1))).drafted).toBe(false);
  });

  it("a version that differs only in the AI label can be put back, by those who may write the page", async () => {
    const text = "Olo flew over the tall dark trees.";
    await fill(text);
    await undoStoryDraftPage(as(actors.parentA), { pageId: idOf(1) });
    await later();
    await updatePageText(as(actors.parentA), idOf(1), text);
    const ai = (await listPageVersions(as(actors.parentA), idOf(1))).versions.find((v) => v.text === text);
    expect(ai?.canRestore).toBe(true);
    await expect(restorePageVersion(as(actors.parentC), idOf(1), ai?.id ?? "")).rejects.toBeInstanceOf(AccessDeniedError);
    const revision = async () => (await db.select({ n: book.contentRevision }).from(book).where(eq(book.id, bookId)))[0]?.n ?? 0;
    const before = await revision();
    await restorePageVersion(as(actors.parentA), idOf(1), ai?.id ?? "");
    expect(await getPageDraftState(as(actors.parentA), idOf(1))).toEqual({ drafted: true, canUndo: true });
    // The printed credit changed with it, so an approval or a PDF of the book before no longer holds.
    expect(await revision()).toBeGreaterThan(before);
  });

  it("a page draft edited back to the author's earlier words keeps its label in the history", async () => {
    const text = "My own words, long enough to keep.";
    await updatePageText(as(actors.parentA), idOf(1), text);
    await recordAiUse(as(actors.parentA), { pageId: idOf(1), feature: "page_draft", provider: "anthropic", model: "synthetic-1", occurredAt: new Date() });
    await recordDraftKept(as(actors.parentA), { pageId: idOf(1) });
    await later();
    await updatePageText(as(actors.parentA), idOf(1), "Olo flew.");
    await updatePageText(as(actors.parentA), idOf(1), text);
    await updatePageText(as(actors.parentA), idOf(1), "");
    const own = (await versions()).filter((v) => v.text === text);
    expect(own).toHaveLength(2);
    await restorePageVersion(as(actors.parentA), idOf(1), own[0]?.id ?? "");
    expect((await getPageDraftState(as(actors.parentA), idOf(1))).drafted).toBe(true);
  });

  it("a new draft after an undo is labelled again", async () => {
    await fill();
    await undoStoryDraftPage(as(actors.parentA), { pageId: idOf(1) });
    await later();
    await fill("Olo slept.");
    expect(await getPageDraftState(as(actors.parentA), idOf(1))).toEqual({ drafted: true, canUndo: true });
  });

  it("works without the ai_features consent: it only takes words off", async () => {
    await fill();
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    await undoStoryDraftPage(as(actors.parentA), { pageId: idOf(1) });
    expect(await textOf(idOf(1))).toBe("");
    await grant(db, ids.famA, ["ai_features"], ids.parentA);
  });

  it("denies whoever may not write the page, another family, staff, jobs and a missing page; refuses bad input", async () => {
    await fill();
    for (const actor of [actors.coAuthorB, actors.parentC, actors.childB, admin, retentionJob]) await denied(undoStoryDraftPage(as(actor), { pageId: idOf(1) }));
    await denied(undoStoryDraftPage(as(actors.parentA), { pageId: "page-missing" }), "not_found");
    await expect(undoStoryDraftPage(as(actors.parentA), { pageId: idOf(1), text: "x" } as { pageId: string })).rejects.toEqual(new InvalidInputError("pageId"));
    expect(await textOf(idOf(1))).toBe("Olo flew.");
  });
});
