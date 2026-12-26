import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  addStoryDraftPage,
  createBook,
  createOutlinePages,
  getBookAiState,
  getStoryDraftSource,
  InvalidInputError,
  recordAiUse,
  saveStoryPlan,
  storyDraftAddWindowMs,
  updatePageText,
  type AccessContext,
  type Database,
} from "../../src/access";
import { aiUseLog, moderationFlag, page } from "../../src/schema";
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
const loggedOn = (pageId: string) => db.select({ provider: aiUseLog.provider, model: aiUseLog.model }).from(aiUseLog).where(and(eq(aiUseLog.pageId, pageId), eq(aiUseLog.feature, "story_draft")));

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

  it("refuses a child's book, a book with no pages or no matching plan, and a prompt", async () => {
    const [childPage] = await db.select({ bookId: page.bookId }).from(page).where(eq(page.id, ids.childPage));
    await expect(getStoryDraftSource(as(actors.parentA), { bookId: childPage?.bookId ?? "" })).rejects.toEqual(new InvalidInputError("bookMode"));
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
    // The first page already has the call's own row.
    await addStoryDraftPage(as(actors.parentA), { pageId: idOf(0), text: "Olo woke." });
    expect(await loggedOn(idOf(0))).toHaveLength(1);
    expect((await getBookAiState(as(actors.parentA), bookId)).polishedWithAiHelpers).toBe(true);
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
  });

  it("needs a recent story draft of this book", async () => {
    await expect(addStoryDraftPage(as(actors.parentA), { pageId: idOf(1), text: "Olo flew." })).rejects.toEqual(new InvalidInputError("draft"));
    await draftLogged(new Date(Date.now() - storyDraftAddWindowMs - 1000));
    await expect(addStoryDraftPage(as(actors.parentA), { pageId: idOf(1), text: "Olo flew." })).rejects.toEqual(new InvalidInputError("draft"));
    expect(await textOf(idOf(1))).toBe("");
  });

  it("denies a child, a co-author, another family, staff and jobs; refuses a child's book and empty words", async () => {
    await draftLogged();
    for (const actor of [actors.childA, actors.parentC, actors.childB, admin, retentionJob]) await denied(addStoryDraftPage(as(actor), { pageId: idOf(1), text: "Olo flew." }));
    await denied(addStoryDraftPage(as(actors.coAuthorB), { pageId: ids.coAuthorPage, text: "Olo flew." }), "co_author_not_allowed");
    await expect(addStoryDraftPage(as(actors.parentA), { pageId: ids.childPage, text: "Olo flew." })).rejects.toEqual(new InvalidInputError("bookMode"));
    await expect(addStoryDraftPage(as(actors.parentA), { pageId: idOf(1), text: "  " })).rejects.toBeInstanceOf(InvalidInputError);
    expect(await textOf(idOf(1))).toBe("");
  });
});

describe("story_draft in D1 (migration 0044)", () => {
  it("is never logged for a child, and a moderation flag accepts it", async () => {
    await expect(recordAiUse(as(actors.childA), { pageId: ids.childPage, feature: "story_draft", provider: "anthropic", model: "m", occurredAt: new Date() })).rejects.toBeInstanceOf(InvalidInputError);
    await db.insert(moderationFlag).values({ familyId: ids.famA, bookId, pageId: idOf(1), source: "ai_output", category: "profanity", aiFeature: "story_draft" });
  });
});
