import type { Actor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, createBook, createOutlinePages, getStoryPlan, InvalidInputError, saveStoryPlan, setBookContributor, type AccessContext, type Database } from "../../src/access";
import { auditLog, book, contributor, page, storyPlan } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// Creating a book's story pages from its outline (SS-70), against a local
// D1: `page.create` on the book, only for a book with no pages, every page
// empty (the outline's notes are never page text) and credited to whoever
// made the outline. Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const admin: Actor = { kind: "admin", staffId: "staff-1" };
let kidBook: string;

const auditCount = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;
const pagesOf = (bookId: string) => db.select().from(page).where(eq(page.bookId, bookId));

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
  // A fresh kid book for child A, with no pages.
  kidBook = (await createBook(as(actors.childA), ids.famA, { title: "", mode: "kid" })).id;
});

describe("createOutlinePages", () => {
  it("lets the child writing the book create its story pages: empty, in order, credited to the child", async () => {
    const pages = await createOutlinePages(as(actors.childA), kidBook, 12);
    expect(pages.map((p) => p.position)).toEqual([...Array(12).keys()]);
    expect(pages.every((p) => p.text === "" && p.layout === "picture_top")).toBe(true);
    const roles = await db.select().from(contributor).where(eq(contributor.bookId, kidBook));
    const writer = roles.find((r) => r.role === "writer" && r.childProfileId === ids.childA)?.id;
    const illustrator = roles.find((r) => r.role === "illustrator" && r.childProfileId === ids.childA)?.id;
    expect(pages.every((p) => p.writerContributorId === writer && p.illustratorContributorId === illustrator)).toBe(true);
    expect((await db.select().from(storyPlan).where(eq(storyPlan.bookId, kidBook)))[0]?.pageCount).toBe(12);
  });

  it("credits an editor-only child for both words and pictures (SS-87)", async () => {
    const familyBook = (await createBook(as(actors.parentA), ids.famA, { title: "", mode: "co" })).id;
    await setBookContributor(as(actors.parentA), familyBook, { kind: "child", childProfileId: ids.siblingA }, ["editor"]);
    const [editorRow] = await db
      .select({ id: contributor.id })
      .from(contributor)
      .where(and(eq(contributor.bookId, familyBook), eq(contributor.childProfileId, ids.siblingA)));
    const pages = await createOutlinePages(as(actors.siblingA), familyBook, 12);
    expect(pages.every((p) => p.writerContributorId === editorRow!.id && p.illustratorContributorId === editorRow!.id)).toBe(true);
  });

  it("creates all 24 pages in one go, keeping a saved plan's answers", async () => {
    const answers = { hero: { kind: "typed", text: "Pip" } };
    await db.insert(storyPlan).values({ bookId: kidBook, structure: "junior_spine", answers });
    expect(await createOutlinePages(as(actors.parentA), kidBook, 24)).toHaveLength(24);
    const [plan] = await db.select().from(storyPlan).where(eq(storyPlan.bookId, kidBook));
    expect(plan).toMatchObject({ pageCount: 24, answers });
    // Changing an answer later keeps the outline's length.
    await saveStoryPlan(as(actors.childA), kidBook, { structure: "junior_spine", answers: { hero: { kind: "choice", choiceId: "robot" } } });
    expect(await getStoryPlan(as(actors.childA), kidBook)).toMatchObject({ pageCount: 24, answers: { hero: { kind: "choice", choiceId: "robot" } } });
  });

  it("refuses a book that already has pages, and a length that isn't 12, 16 or 24", async () => {
    await expect(createOutlinePages(as(actors.parentA), ids.bookA, 12)).rejects.toBeInstanceOf(InvalidInputError);
    for (const count of [0, 13, 32, -1]) {
      await expect(createOutlinePages(as(actors.childA), kidBook, count)).rejects.toBeInstanceOf(InvalidInputError);
    }
    await createOutlinePages(as(actors.childA), kidBook, 16);
    await expect(createOutlinePages(as(actors.childA), kidBook, 16)).rejects.toMatchObject({ field: "pages_exist" });
    expect(await pagesOf(kidBook)).toHaveLength(16);
  });

  it("denies other families, a child who isn't writing the book, staff and missing books, creating nothing", async () => {
    await expectDenied(() => createOutlinePages(as(actors.parentC), kidBook, 12), "outside_family");
    await expectDenied(() => createOutlinePages(as(actors.childB), kidBook, 12), "outside_family");
    await expectDenied(() => createOutlinePages(as(actors.siblingA), kidBook, 12), "not_a_contributor");
    await expectDenied(() => createOutlinePages(as(admin), kidBook, 12), "staff_not_allowed");
    await expectDenied(() => createOutlinePages(as(actors.parentA), "no-such-book", 12), "not_found");
    expect(await pagesOf(kidBook)).toHaveLength(0);
  });

  it("denies the family's child once parental consent is withdrawn", async () => {
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expectDenied(() => createOutlinePages(as(actors.childA), kidBook, 12), "consent_required");
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
    expect(await pagesOf(kidBook)).toHaveLength(0);
    expect(await db.select().from(book).where(eq(book.id, kidBook))).toHaveLength(1);
  });
});
