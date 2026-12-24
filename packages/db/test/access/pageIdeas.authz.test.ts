import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  choosePageIdeas,
  createBook,
  createOutlinePages,
  getPageIdeasSource,
  getStoryPlan,
  InvalidInputError,
  offerPageIdeas,
  saveStoryPlan,
  type AccessContext,
  type Database,
  type PageIdeasDecision,
} from "../../src/access";
import { aiUseLog, auditLog, moderationFlag, page, storyPlan } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// AI page ideas (SS-234), against a local D1: whoever may change the book and
// use AI on its first page, with VPC and ai_features consent. Ideas are only
// ever offered; the author takes them. Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const answers = { hero: { kind: "typed", text: "Pip teh dragon" } } as const;
const emptyBoard = { character: { name: "", traits: "", wants: "" }, setting: { place: "", when: "" }, storyTypes: [], board: { beginning: [], middle: [], end: [] } };
let kidBook: string;

const ideasOf = (word: string, count = 12) => Array.from({ length: count }, (_, i) => (i === 3 ? null : `${word} ${i}. What happens?`));

async function denied(run: () => Promise<unknown>, reason: string) {
  const error = await run().catch((e: unknown) => e);
  expect(error).toBeInstanceOf(AccessDeniedError);
  expect((error as AccessDeniedError).reason).toBe(reason);
}

/** Every page-ideas function, tried by one actor on one book. */
const everything = (actor: Actor, bookId: string): (() => Promise<unknown>)[] => [
  () => getPageIdeasSource(as(actor), { bookId }),
  () => offerPageIdeas(as(actor), { bookId, ideas: ideasOf("Pip") }),
  () => choosePageIdeas(as(actor), { bookId, choice: "use", offerId: "offer-1" }),
  () => choosePageIdeas(as(actor), { bookId, choice: "keep_mine" }),
  () => choosePageIdeas(as(actor), { bookId, choice: "remove" }),
];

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
  kidBook = (await createBook(as(actors.childA), ids.famA, { title: "", mode: "kid" })).id;
  await saveStoryPlan(as(actors.childA), kidBook, { structure: "junior_spine", answers });
  await createOutlinePages(as(actors.childA), kidBook, 12);
});

/** A session whose next write is beaten by someone else's change. */
function beatenBy(actor: Actor, other: () => Promise<unknown>): AccessContext {
  let pending = true;
  const racing = new Proxy(db, {
    get(target, key) {
      if (key !== "batch") return Reflect.get(target, key) as unknown;
      return async (statements: Parameters<Database["batch"]>[0]) => {
        if (pending) {
          pending = false;
          await other();
        }
        return target.batch(statements);
      };
    },
  });
  return { db: racing, actor };
}

describe("page ideas: two sessions at once", () => {
  const stored = async () => (await getStoryPlan(as(actors.childA), kidBook))?.pageIdeas ?? null;
  const offer = async (word: string) => (await offerPageIdeas(as(actors.childA), { bookId: kidBook, ideas: ideasOf(word) })).offered?.id ?? "";
  const remove = () => choosePageIdeas(as(actors.parentA), { bookId: kidBook, choice: "remove" });

  it("a new offer never brings back ideas someone else just removed", async () => {
    await choosePageIdeas(as(actors.childA), { bookId: kidBook, choice: "use", offerId: await offer("Old") });
    await offerPageIdeas(beatenBy(actors.childA, remove), { bookId: kidBook, ideas: ideasOf("New") });
    expect(await stored()).toMatchObject({ offered: { ideas: ideasOf("New") }, chosen: null });
  });

  it("an offer replaced or turned down in between can't be used", async () => {
    for (const other of [() => offer("Newer"), remove]) {
      const offerId = await offer("Pip");
      const error = await choosePageIdeas(beatenBy(actors.childA, other), { bookId: kidBook, choice: "use", offerId }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(InvalidInputError);
      expect((await stored())?.chosen ?? null).toBeNull();
    }
  });

  it("turning an offer down keeps the ideas someone else just started using", async () => {
    const offerId = await offer("Pip");
    const use = () => choosePageIdeas(as(actors.parentA), { bookId: kidBook, choice: "use", offerId });
    await choosePageIdeas(beatenBy(actors.childA, use), { bookId: kidBook, choice: "keep_mine" });
    expect(await stored()).toEqual({ offered: null, chosen: ideasOf("Pip") });
  });
});

describe("page ideas: allowed", () => {
  it.each([
    ["the child writing the book", actors.childA],
    ["the family's parent", actors.parentA],
  ])("%s gets the saved plan and the first page as the source", async (_, actor) => {
    const source = await getPageIdeasSource(as(actor), { bookId: kidBook });
    const [first] = await db.select({ id: page.id }).from(page).where(and(eq(page.bookId, kidBook), eq(page.position, 0)));
    expect(source).toMatchObject({ pageId: first?.id, familyId: ids.famA, parentMode: false, plan: { answers, pageCount: 12, pageIdeas: null } });
  });

  it("offers first, uses only on the author's say-so, and never touches the answers or the pages", async () => {
    const ideas = ideasOf("Pip");
    const { offered } = await offerPageIdeas(as(actors.childA), { bookId: kidBook, ideas });
    expect((await getStoryPlan(as(actors.childA), kidBook))?.pageIdeas).toEqual({ offered: { id: offered?.id, ideas }, chosen: null });

    await choosePageIdeas(as(actors.childA), { bookId: kidBook, choice: "use", offerId: offered?.id ?? "" });
    const plan = await getStoryPlan(as(actors.childA), kidBook);
    expect(plan).toMatchObject({ answers, pageIdeas: { offered: null, chosen: ideas } });
    expect((await db.select({ text: page.text }).from(page).where(eq(page.bookId, kidBook))).every((p) => p.text === "")).toBe(true);
  });

  it("a new offer leaves the ideas in use alone until it is taken; keep_mine drops the offer, remove drops both", async () => {
    const first = await offerPageIdeas(as(actors.childA), { bookId: kidBook, ideas: ideasOf("First") });
    await choosePageIdeas(as(actors.childA), { bookId: kidBook, choice: "use", offerId: first.offered?.id ?? "" });
    const second = await offerPageIdeas(as(actors.childA), { bookId: kidBook, ideas: ideasOf("Second") });
    expect(second.chosen).toEqual(ideasOf("First"));
    // The answer to an older offer is refused.
    await expect(choosePageIdeas(as(actors.childA), { bookId: kidBook, choice: "use", offerId: first.offered?.id ?? "" })).rejects.toEqual(new InvalidInputError("offerId"));
    expect(await choosePageIdeas(as(actors.childA), { bookId: kidBook, choice: "keep_mine" })).toEqual({ offered: null, chosen: ideasOf("First") });
    await choosePageIdeas(as(actors.parentA), { bookId: kidBook, choice: "remove" });
    expect((await getStoryPlan(as(actors.childA), kidBook))?.pageIdeas).toBeNull();
  });

  it("saving the plan keeps the ideas", async () => {
    await offerPageIdeas(as(actors.childA), { bookId: kidBook, ideas: ideasOf("Pip") });
    const saved = await saveStoryPlan(as(actors.childA), kidBook, { structure: "junior_spine", answers: {} });
    expect(saved.pageIdeas?.offered?.ideas).toEqual(ideasOf("Pip"));
  });
});

describe("page ideas: denied", () => {
  it("cross-family parents and children, staff and jobs", async () => {
    for (const run of [...everything(actors.parentC, kidBook), ...everything(actors.childB, kidBook)]) await denied(run, "outside_family");
    for (const run of everything(admin, kidBook)) await denied(run, "staff_not_allowed");
    for (const run of everything(retentionJob, kidBook)) await expect(run()).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("a sibling who isn't making the book", async () => {
    for (const run of everything(actors.siblingA, kidBook)) await denied(run, "not_a_contributor");
  });

  it("a missing book looks like any denial, and is audited", async () => {
    await denied(() => getPageIdeasSource(as(actors.parentA), { bookId: "book-missing" }), "not_found");
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.action, "authz.denied"), eq(auditLog.resourceId, "book-missing")));
    expect(rows.length).toBeGreaterThan(0);
  });

  it("without ai_features consent nothing is asked, offered or used, but ideas can still be turned down", async () => {
    const { offered } = await offerPageIdeas(as(actors.childA), { bookId: kidBook, ideas: ideasOf("Pip") });
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    try {
      await denied(() => getPageIdeasSource(as(actors.childA), { bookId: kidBook }), "consent_required");
      await denied(() => offerPageIdeas(as(actors.childA), { bookId: kidBook, ideas: ideasOf("Pip") }), "consent_required");
      await denied(() => choosePageIdeas(as(actors.childA), { bookId: kidBook, choice: "use", offerId: offered?.id ?? "" }), "consent_required");
      expect(await choosePageIdeas(as(actors.childA), { bookId: kidBook, choice: "remove" })).toEqual({ offered: null, chosen: null });
    } finally {
      await grant(db, ids.famA, ["ai_features"], ids.parentA);
    }
  });

  it("a parent-mode book's parent board is the family's parent's only", async () => {
    const book = (await createBook(as(actors.parentA), ids.famA, { title: "", mode: "parent" })).id;
    await saveStoryPlan(as(actors.parentA), book, { structure: "parent_board", answers: { ...emptyBoard, template: null } });
    await createOutlinePages(as(actors.parentA), book, 12);
    expect((await getPageIdeasSource(as(actors.parentA), { bookId: book })).parentMode).toBe(true);
    for (const run of everything(actors.childA, book)) await expect(run()).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("before the pages are made", async () => {
    const book = (await createBook(as(actors.childA), ids.famA, { title: "", mode: "kid" })).id;
    await saveStoryPlan(as(actors.childA), book, { structure: "junior_spine", answers });
    await expect(getPageIdeasSource(as(actors.childA), { bookId: book })).rejects.toEqual(new InvalidInputError("pages"));
  });

  it("refuses bad input: the wrong number of ideas, an idea that's too long, ideas sent with a choice", async () => {
    const ctx = as(actors.childA);
    await expect(offerPageIdeas(ctx, { bookId: kidBook, ideas: ideasOf("Pip", 16) })).rejects.toEqual(new InvalidInputError("ideas"));
    await expect(offerPageIdeas(ctx, { bookId: kidBook, ideas: ideasOf("a".repeat(261)) })).rejects.toEqual(new InvalidInputError("ideas"));
    const withIdeas = { bookId: kidBook, choice: "use", offerId: "x", ideas: ideasOf("Mine") } as unknown as PageIdeasDecision;
    await expect(choosePageIdeas(ctx, withIdeas)).rejects.toEqual(new InvalidInputError("choice"));
  });
});

describe("page_ideas in D1 (migration 0041)", () => {
  it("the AI-use log and moderation flags accept the feature", async () => {
    const at = { familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage };
    await db.insert(aiUseLog).values({ ...at, actorType: "parent", childProfileId: null, feature: "page_ideas", provider: "synthetic", model: "synthetic", occurredAt: new Date() });
    await db.insert(moderationFlag).values({ ...at, source: "ai_output", category: "profanity", aiFeature: "page_ideas" });
    expect(await db.select({ feature: aiUseLog.feature }).from(aiUseLog)).toEqual([{ feature: "page_ideas" }]);
  });

  it("stored ideas that don't fit the book read as none", async () => {
    await db.update(storyPlan).set({ pageIdeas: { offered: null, chosen: ["Only one?"] } }).where(eq(storyPlan.bookId, kidBook));
    expect((await getStoryPlan(as(actors.childA), kidBook))?.pageIdeas).toBeNull();
  });
});
