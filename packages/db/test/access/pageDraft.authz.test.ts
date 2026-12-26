import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  createBook,
  createOutlinePages,
  getBookAiState,
  getPageDraftSource,
  InvalidInputError,
  recordAiUse,
  recordDraftKept,
  saveStoryPlan,
  updatePageText,
  type AccessContext,
  type Database,
} from "../../src/access";
import { aiUseLog, moderationFlag, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// Authorization tests for parent-mode page drafts (SS-235), against a local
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

async function deniedWith(actor: Actor, pageId: string, reason: string) {
  const error = await getPageDraftSource(as(actor), { pageId }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
}

beforeAll(async () => {
  ({ db, dispose } = await localD1());
  await seed(db);
  await grant(db, ids.famA, ["ai_features"], ids.parentA);
  await grant(db, ids.famB, ["ai_features"], ids.parentB);
  bookId = (await createBook(as(actors.parentA), ids.famA, { title: "", mode: "parent" })).id;
  await saveStoryPlan(as(actors.parentA), bookId, { structure: "parent_board", answers });
  await createOutlinePages(as(actors.parentA), bookId, 12);
  pageIds = (await db.select({ id: page.id }).from(page).where(eq(page.bookId, bookId)).orderBy(page.position)).map((p) => p.id);
  await updatePageText(as(actors.parentA), idOf(0), "Olo blinked.");
});

afterAll(async () => {
  await dispose();
});

describe("getPageDraftSource: allowed", () => {
  it("gives the family's parent the plan, the page's words and the page before, and writes nothing", async () => {
    expect(await getPageDraftSource(as(actors.parentA), { pageId: idOf(1) })).toMatchObject({
      scope: { familyId: ids.famA, bookId, childProfileId: null },
      pageId: idOf(1),
      position: 1,
      text: "",
      previousText: "Olo blinked.",
      plan: { structure: "parent_board", pageCount: 12, answers: { character: { name: "Olo" } } },
    });
    expect(await getPageDraftSource(as(actors.parentA), { pageId: idOf(0) })).toMatchObject({ position: 0, text: "Olo blinked.", previousText: "" });
    expect((await db.select({ text: page.text }).from(page).where(and(eq(page.bookId, bookId), eq(page.position, 1))))[0]?.text).toBe("");
  });
});

describe("getPageDraftSource: denied", () => {
  it("a child, a co-author, another family, staff and background jobs", async () => {
    await deniedWith(actors.childA, idOf(1), "child_not_allowed");
    await deniedWith(actors.parentC, idOf(1), "outside_family");
    await deniedWith(actors.childB, idOf(1), "outside_family");
    await deniedWith(admin, idOf(1), "staff_not_allowed");
    await expect(getPageDraftSource(as(retentionJob), { pageId: idOf(1) })).rejects.toBeInstanceOf(AccessDeniedError);
    await deniedWith(actors.parentA, "page-missing", "not_found");
  });

  it("a child who may not write the page, and a child's book whose pages didn't come from a plan (SS-240)", async () => {
    await deniedWith(actors.siblingA, ids.childPage, "not_a_contributor");
    await expect(getPageDraftSource(as(actors.childA), { pageId: ids.childPage })).rejects.toEqual(new InvalidInputError("pages"));
  });

  it("without the family's ai_features consent", async () => {
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    await deniedWith(actors.parentA, idOf(1), "consent_required");
    await grant(db, ids.famA, ["ai_features"], ids.parentA);
  });

  it("a parent-mode book whose pages didn't come from a plan", async () => {
    await db.insert(page).values({ id: "page-no-plan", bookId: ids.bookA2, position: 0, text: "Synthetic." });
    await expect(getPageDraftSource(as(actors.parentA), { pageId: "page-no-plan" })).rejects.toEqual(new InvalidInputError("pages"));
  });

  it("bad input, such as a prompt", async () => {
    for (const input of [{ pageId: "" }, { pageId: idOf(1), prompt: "write my book" }] as unknown as { pageId: string }[]) {
      await expect(getPageDraftSource(as(actors.parentA), input)).rejects.toBeInstanceOf(InvalidInputError);
    }
  });
});

describe("page_draft in the AI-use log (migration 0042)", () => {
  const use = (pageId: string) => ({ pageId, feature: "page_draft", provider: "anthropic", model: "synthetic", occurredAt: new Date() }) as const;

  it("a kept draft (SS-240) needs a draft of that page, takes its model, and denies who may not write there", async () => {
    await expect(recordDraftKept(as(actors.childA), { pageId: ids.childPage })).rejects.toEqual(new InvalidInputError("draft"));
    await recordAiUse(as(actors.childA), use(ids.childPage));
    for (const actor of [actors.siblingA, actors.childB, actors.parentC, admin, retentionJob]) await expect(recordDraftKept(as(actor), { pageId: ids.childPage })).rejects.toBeInstanceOf(AccessDeniedError);
    expect((await getBookAiState(as(actors.parentA), ids.bookA)).wordsDraftedByAi).toBe(false);
    await recordDraftKept(as(actors.childA), { pageId: ids.childPage });
    expect(await db.select({ child: aiUseLog.childProfileId, model: aiUseLog.model }).from(aiUseLog).where(and(eq(aiUseLog.pageId, ids.childPage), eq(aiUseLog.feature, "draft_kept")))).toEqual([{ child: ids.childA, model: "synthetic" }]);
    expect(await getBookAiState(as(actors.parentA), ids.bookA)).toMatchObject({ wordsDraftedByAi: true, polishedWithAiHelpers: false });
  });

  it("denies keeping a draft in a parent-written book to a child", async () => {
    await expect(recordDraftKept(as(actors.childA), { pageId: idOf(1) })).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("is logged on its page and turns on the \"polished with AI helpers\" credit", async () => {
    expect((await getBookAiState(as(actors.parentA), bookId)).polishedWithAiHelpers).toBe(false);
    await recordAiUse(as(actors.parentA), use(idOf(1)));
    expect(await db.select({ feature: aiUseLog.feature, actorType: aiUseLog.actorType }).from(aiUseLog).where(eq(aiUseLog.pageId, idOf(1)))).toEqual([{ feature: "page_draft", actorType: "parent" }]);
    expect((await getBookAiState(as(actors.parentA), bookId)).polishedWithAiHelpers).toBe(true);
  });

  it("D1 accepts it on a moderation flag", async () => {
    await db.insert(moderationFlag).values({ familyId: ids.famA, bookId, pageId: idOf(1), source: "ai_output", category: "profanity", aiFeature: "page_draft" });
  });
});
