import { contributorRoles as policyContributorRoles, type Actor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  createBook,
  createOutlinePages,
  InvalidInputError,
  listBookContributors,
  setBookContributor,
  getPageAbilities,
  setBookMode,
  updatePageText,
  type AccessContext,
  type Database,
} from "../../src/access";
import { auditLog, book, contributor, contributorRoles, family, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// Shared books (SS-87), against a local D1: the family's parent adds family
// members to a book with roles and sets its mode; children, co-authors,
// other families and staff can't. People outside the family are never added
// here. A role a page is credited to can't be taken away. Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const childA = { kind: "child", childProfileId: ids.childA } as const;
const sibling = { kind: "child", childProfileId: ids.siblingA } as const;
const parentA = { kind: "parent", parentUserId: ids.parentA } as const;
let kidBook: string;

const auditCount = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;
const rolesOf = async (bookId: string, childProfileId: string) =>
  (await db.select({ role: contributor.role }).from(contributor).where(and(eq(contributor.bookId, bookId), eq(contributor.childProfileId, childProfileId))))
    .map((r) => r.role)
    .sort();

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
  // A fresh kid book by child A: A is its writer and illustrator.
  kidBook = (await createBook(as(actors.childA), ids.famA, { title: "", mode: "kid" })).id;
  await db.update(family).set({ legalHold: false });
});

describe("setBookContributor", () => {
  it("lets the family's parent add a sibling with roles and change them, and lists everyone", async () => {
    await setBookContributor(as(actors.parentA), kidBook, sibling, ["illustrator"]);
    expect(await rolesOf(kidBook, ids.siblingA)).toEqual(["illustrator"]);
    const list = await setBookContributor(as(actors.parentA), kidBook, sibling, ["writer", "editor", "writer"]);
    expect(await rolesOf(kidBook, ids.siblingA)).toEqual(["editor", "writer"]);
    expect(list.find((p) => p.person.kind === "child" && p.person.childProfileId === ids.siblingA)).toEqual({ person: sibling, roles: ["writer", "editor"], inFamily: true });
    expect(list.find((p) => p.person.kind === "child" && p.person.childProfileId === ids.childA)?.roles).toEqual(["writer", "illustrator"]);
  });

  it("adds the parent themselves, and an empty list takes someone off the book", async () => {
    await setBookContributor(as(actors.parentA), kidBook, parentA, ["editor"]);
    await setBookContributor(as(actors.parentA), kidBook, sibling, ["writer"]);
    await setBookContributor(as(actors.parentA), kidBook, sibling, []);
    expect(await rolesOf(kidBook, ids.siblingA)).toEqual([]);
    const list = await listBookContributors(as(actors.parentA), kidBook);
    expect(list.find((p) => p.person.kind === "parent")).toEqual({ person: parentA, roles: ["editor"], inFamily: true });
  });

  it("won't take away a role a page is credited to", async () => {
    await createOutlinePages(as(actors.childA), kidBook, 12);
    await expect(setBookContributor(as(actors.parentA), kidBook, childA, ["illustrator"])).rejects.toMatchObject({ field: "credited" });
    expect(await rolesOf(kidBook, ids.childA)).toEqual(["illustrator", "writer"]);
    // Adding a role still works.
    await setBookContributor(as(actors.parentA), kidBook, childA, ["writer", "illustrator", "editor"]);
    expect(await rolesOf(kidBook, ids.childA)).toEqual(["editor", "illustrator", "writer"]);
  });

  it("keeps a credit made at the same moment: a page credited just before the delete keeps the role and refuses the change", async () => {
    await setBookContributor(as(actors.parentA), kidBook, sibling, ["writer", "editor"]);
    const [writerRow] = await db
      .select({ id: contributor.id })
      .from(contributor)
      .where(and(eq(contributor.bookId, kidBook), eq(contributor.childProfileId, ids.siblingA), eq(contributor.role, "writer")));
    // A page credited to the role appears between the credit check and the delete.
    const racing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "batch") return Reflect.get(target, prop, receiver);
        return async (statements: Parameters<Database["batch"]>[0]) => {
          await target.insert(page).values({ id: crypto.randomUUID(), bookId: kidBook, position: 0, writerContributorId: writerRow!.id });
          return target.batch(statements);
        };
      },
    }) as Database;
    await expect(setBookContributor({ db: racing, actor: actors.parentA }, kidBook, sibling, ["editor"])).rejects.toMatchObject({ field: "credited" });
    expect(await rolesOf(kidBook, ids.siblingA)).toEqual(["editor", "writer"]);
    const [credited] = await db.select({ writer: page.writerContributorId }).from(page).where(eq(page.bookId, kidBook));
    expect(credited?.writer).toBe(writerRow!.id);
  });

  it("on legal hold, keeps everyone on the book", async () => {
    await setBookContributor(as(actors.parentA), kidBook, sibling, ["writer"]);
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    await setBookContributor(as(actors.parentA), kidBook, sibling, []);
    expect(await rolesOf(kidBook, ids.siblingA)).toEqual(["writer"]);
  });

  it("refuses people from another family, unknown roles and malformed people, changing nothing", async () => {
    const bad: [unknown, unknown][] = [
      [{ kind: "child", childProfileId: ids.childB }, ["writer"]],
      [{ kind: "parent", parentUserId: ids.parentB }, ["writer"]],
      [{ kind: "child", childProfileId: "no-such-child" }, ["writer"]],
      [{ kind: "teacher", id: "x" }, ["writer"]],
      [sibling, ["author"]],
      [sibling, "writer"],
    ];
    for (const [person, roles] of bad) {
      await expect(setBookContributor(as(actors.parentA), kidBook, person as never, roles as never)).rejects.toBeInstanceOf(InvalidInputError);
    }
    expect(await rolesOf(kidBook, ids.siblingA)).toEqual([]);
    expect(await rolesOf(kidBook, ids.childB)).toEqual([]);
  });

  it("denies children, co-authors, other families, staff and missing books, changing nothing", async () => {
    await expectDenied(() => setBookContributor(as(actors.childA), kidBook, sibling, ["writer"]), "child_not_allowed");
    await expectDenied(() => setBookContributor(as(actors.childA), kidBook, childA, []), "child_not_allowed");
    await expectDenied(() => setBookContributor(as(actors.coAuthorB), ids.bookA, sibling, ["writer"]), "co_author_not_allowed");
    await expectDenied(() => setBookContributor(as(actors.parentC), kidBook, sibling, ["writer"]), "outside_family");
    await expectDenied(() => setBookContributor(as(admin), kidBook, sibling, ["writer"]), "staff_not_allowed");
    await expectDenied(() => setBookContributor(as(actors.parentA), "no-such-book", sibling, ["writer"]), "not_found");
    expect(await rolesOf(kidBook, ids.siblingA)).toEqual([]);
  });

  it("needs parental consent to add a child, but a parent can still take someone off without it", async () => {
    await setBookContributor(as(actors.parentA), kidBook, sibling, ["writer"]);
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expectDenied(() => setBookContributor(as(actors.parentA), kidBook, sibling, ["writer", "editor"]), "consent_required");
      await setBookContributor(as(actors.parentA), kidBook, sibling, []);
      expect(await rolesOf(kidBook, ids.siblingA)).toEqual([]);
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
  });
});

describe("listBookContributors", () => {
  it("shows the family who's on the book, and marks an invited co-author as not family", async () => {
    const list = await listBookContributors(as(actors.childA), ids.bookA);
    expect(list.find((p) => p.person.kind === "parent" && p.person.parentUserId === ids.parentB)?.inFamily).toBe(false);
    expect(list.find((p) => p.person.kind === "child" && p.person.childProfileId === ids.childA)?.inFamily).toBe(true);
  });

  it("denies other families, staff and missing books", async () => {
    await expectDenied(() => listBookContributors(as(actors.parentC), kidBook), "outside_family");
    await expectDenied(() => listBookContributors(as(actors.childB), kidBook), "outside_family");
    await expectDenied(() => listBookContributors(as(admin), kidBook), "staff_not_allowed");
    await expectDenied(() => listBookContributors(as(actors.parentA), "no-such-book"), "not_found");
  });
});

describe("roles decide which part of a page a child may change (SS-87)", () => {
  it("a child on the book only as illustrator can't change the words; as writer they can", async () => {
    await createOutlinePages(as(actors.childA), kidBook, 12);
    const [first] = await db.select({ id: page.id }).from(page).where(and(eq(page.bookId, kidBook), eq(page.position, 0)));
    await setBookContributor(as(actors.parentA), kidBook, sibling, ["illustrator"]);
    await expectDenied(() => updatePageText(as(actors.siblingA), first!.id, "Synthetic words"), "role_not_allowed");
    await setBookContributor(as(actors.parentA), kidBook, sibling, ["writer"]);
    await updatePageText(as(actors.siblingA), first!.id, "Synthetic words");
    // The family's parent isn't limited by role.
    await updatePageText(as(actors.parentA), first!.id, "Synthetic parent words");
  });

  it("getPageAbilities tells the editor which parts the actor may change, and denies other families", async () => {
    await createOutlinePages(as(actors.childA), kidBook, 12);
    const [first] = await db.select({ id: page.id }).from(page).where(and(eq(page.bookId, kidBook), eq(page.position, 0)));
    await setBookContributor(as(actors.parentA), kidBook, sibling, ["illustrator"]);
    // The page is child A's (the outline credited them), so only child A or the parent decides suggestions; only grown-ups suggest.
    expect(await getPageAbilities(as(actors.siblingA), first!.id)).toEqual({ write: false, illustrate: true, suggest: false, decideSuggestions: false, passTurn: true, characters: true, dictate: false });
    expect(await getPageAbilities(as(actors.childA), first!.id)).toEqual({ write: true, illustrate: true, suggest: false, decideSuggestions: true, passTurn: true, characters: true, dictate: false });
    expect(await getPageAbilities(as(actors.parentA), first!.id)).toEqual({ write: true, illustrate: true, suggest: true, decideSuggestions: true, passTurn: true, characters: true, dictate: false });
    await expectDenied(() => getPageAbilities(as(actors.parentC), first!.id), "outside_family");
    await expectDenied(() => getPageAbilities(as(admin), first!.id), "staff_not_allowed");
    await expectDenied(() => getPageAbilities(as(actors.parentA), "no-such-page"), "not_found");
  });

  it("the policy's roles match the database's", () => {
    expect([...policyContributorRoles]).toEqual([...contributorRoles]);
  });
});

describe("setBookMode", () => {
  it("lets the family's parent set the mode, and refuses an unknown one", async () => {
    expect(await setBookMode(as(actors.parentA), kidBook, "co")).toEqual({ bookId: kidBook, mode: "co" });
    expect((await db.select({ mode: book.mode }).from(book).where(eq(book.id, kidBook)))[0]?.mode).toBe("co");
    await expect(setBookMode(as(actors.parentA), kidBook, "class" as never)).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("denies children, co-authors, other families and staff", async () => {
    await expectDenied(() => setBookMode(as(actors.childA), kidBook, "co"), "child_not_allowed");
    await expectDenied(() => setBookMode(as(actors.coAuthorB), ids.bookA, "co"), "co_author_not_allowed");
    await expectDenied(() => setBookMode(as(actors.parentC), kidBook, "co"), "outside_family");
    await expectDenied(() => setBookMode(as(admin), kidBook, "co"), "staff_not_allowed");
    expect((await db.select({ mode: book.mode }).from(book).where(eq(book.id, kidBook)))[0]?.mode).toBe("kid");
  });
});
