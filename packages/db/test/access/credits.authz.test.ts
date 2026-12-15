import type { Actor } from "@storybook-studio/policy";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  createBook,
  createOutlinePages,
  InvalidInputError,
  listPageCredits,
  reassignPageCredit,
  setBookContributor,
  updatePageText,
  type AccessContext,
  type Database,
} from "../../src/access";
import { auditLog, contributor, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, ids, seed } from "./seed";

// Page credits (SS-88), against a local D1: the server credits whoever saves
// the first words on a page; once a part has content only the family's
// parent can give it to someone else, and that is logged. Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const childA = { kind: "child", childProfileId: ids.childA } as const;
const sibling = { kind: "child", childProfileId: ids.siblingA } as const;
const parentA = { kind: "parent", parentUserId: ids.parentA } as const;
let bookId: string;
let pageIds: string[];

const rowId = async (who: { childProfileId?: string; parentUserId?: string }, role: "writer" | "illustrator" | "editor") => {
  const [row] = await db
    .select({ id: contributor.id })
    .from(contributor)
    .where(
      and(
        eq(contributor.bookId, bookId),
        eq(contributor.role, role),
        who.childProfileId ? eq(contributor.childProfileId, who.childProfileId) : eq(contributor.parentUserId, who.parentUserId ?? ""),
      ),
    );
  return row?.id ?? null;
};
const writerOf = async (pageId: string) => (await db.select({ w: page.writerContributorId }).from(page).where(eq(page.id, pageId)))[0]?.w ?? null;
const auditCount = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;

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
  // A kid book by child A (writer and illustrator), outlined by child A, with
  // the sibling added as a writer.
  bookId = (await createBook(as(actors.childA), ids.famA, { title: "", mode: "kid" })).id;
  await createOutlinePages(as(actors.childA), bookId, 12);
  await setBookContributor(as(actors.parentA), bookId, sibling, ["writer"]);
  pageIds = (await db.select({ id: page.id }).from(page).where(eq(page.bookId, bookId)).orderBy(asc(page.position))).map((p) => p.id);
});

describe("credit on save", () => {
  it("the first words credit whoever writes them; later edits keep the credit", async () => {
    const [first] = pageIds;
    // The outline credited child A; the page is still empty, so the sibling's words are theirs.
    expect(await writerOf(first!)).toBe(await rowId({ childProfileId: ids.childA }, "writer"));
    await updatePageText(as(actors.siblingA), first!, "Synthetic first words");
    expect(await writerOf(first!)).toBe(await rowId({ childProfileId: ids.siblingA }, "writer"));
    // Child A and the parent change those words: the page stays the sibling's.
    await updatePageText(as(actors.childA), first!, "Synthetic first words, changed");
    await updatePageText(as(actors.parentA), first!, "Synthetic first words, fixed");
    expect(await writerOf(first!)).toBe(await rowId({ childProfileId: ids.siblingA }, "writer"));
  });

  it("saving blank words credits no one, and the page still counts as empty after", async () => {
    const [, second] = pageIds;
    for (const blank of ["   ", "\n", "\t\n\u00a0"]) {
      await updatePageText(as(actors.childA), second!, blank);
      expect(await writerOf(second!)).toBe(await rowId({ childProfileId: ids.childA }, "writer"));
    }
    // A newline-only page is still empty: the first real words are the sibling's.
    await updatePageText(as(actors.siblingA), second!, "Synthetic real words");
    expect(await writerOf(second!)).toBe(await rowId({ childProfileId: ids.siblingA }, "writer"));
  });

  it("an uncredited page goes to the parent who writes it, who joins the book as its writer", async () => {
    const [, , third] = pageIds;
    await db.update(page).set({ writerContributorId: null }).where(eq(page.id, third!));
    expect(await rowId({ parentUserId: ids.parentA }, "writer")).toBeNull();
    await updatePageText(as(actors.parentA), third!, "Synthetic grown-up words");
    const parentRow = await rowId({ parentUserId: ids.parentA }, "writer");
    expect(parentRow).not.toBeNull();
    expect(await writerOf(third!)).toBe(parentRow);
  });
});

describe("listPageCredits", () => {
  it("allowed: the family's parent and a contributing child read each page's writer and illustrator", async () => {
    await updatePageText(as(actors.siblingA), pageIds[0]!, "Synthetic words");
    const credits = await listPageCredits(as(actors.parentA), bookId);
    expect(credits).toHaveLength(12);
    expect(credits[0]).toEqual({ pageId: pageIds[0], position: 0, writer: sibling, illustrator: childA });
    expect(credits[1]).toEqual({ pageId: pageIds[1], position: 1, writer: childA, illustrator: childA });
    expect(await listPageCredits(as(actors.childA), bookId)).toEqual(credits);
  });

  it("denied: another family, staff, and a missing book", async () => {
    await expectDenied(() => listPageCredits(as(actors.parentC), bookId), "outside_family");
    await expectDenied(() => listPageCredits(as(admin), bookId), "staff_not_allowed");
    await expectDenied(() => listPageCredits(as(actors.parentA), "no-such-book"), "not_found");
  });
});

describe("reassignPageCredit", () => {
  it("allowed: the family's parent gives a written page to someone who writes on the book, logged with IDs only", async () => {
    const [first] = pageIds;
    await updatePageText(as(actors.childA), first!, "Synthetic words");
    const from = await rowId({ childProfileId: ids.childA }, "writer");
    const to = await rowId({ childProfileId: ids.siblingA }, "writer");
    const view = await reassignPageCredit(as(actors.parentA), first!, "writer", sibling);
    expect(view).toEqual({ pageId: first, position: 0, writer: sibling, illustrator: childA });
    const [logged] = await db.select().from(auditLog).where(and(eq(auditLog.action, "page.credit_reassigned"), eq(auditLog.resourceId, first!)));
    expect(logged).toMatchObject({ familyId: ids.famA, actorType: "parent", actorId: ids.parentA, resourceType: "page", metadata: { part: "writer", from, to } });
  });

  it("refused: someone with no role covering that part", async () => {
    const [first] = pageIds;
    // The sibling only writes, so they can't be given the picture; the parent isn't on the book.
    await expect(reassignPageCredit(as(actors.parentA), first!, "illustrator", sibling)).rejects.toEqual(new InvalidInputError("person"));
    await expect(reassignPageCredit(as(actors.parentA), first!, "writer", parentA)).rejects.toEqual(new InvalidInputError("person"));
    await expect(reassignPageCredit(as(actors.parentA), first!, "cover" as "writer", childA)).rejects.toEqual(new InvalidInputError("part"));
  });

  it("an editor can be given either part", async () => {
    const [first] = pageIds;
    await setBookContributor(as(actors.parentA), bookId, sibling, ["editor"]);
    await reassignPageCredit(as(actors.parentA), first!, "illustrator", sibling);
    expect((await listPageCredits(as(actors.parentA), bookId))[0]?.illustrator).toEqual(sibling);
  });

  it("denied: children, an invited co-author, another family and staff; the credit doesn't move", async () => {
    const [first] = pageIds;
    const before = await writerOf(first!);
    await expectDenied(() => reassignPageCredit(as(actors.childA), first!, "writer", sibling), "child_not_allowed");
    await expectDenied(() => reassignPageCredit(as(actors.siblingA), first!, "writer", sibling), "child_not_allowed");
    await expectDenied(() => reassignPageCredit(as(actors.coAuthorB), ids.coAuthorPage, "writer", sibling), "co_author_not_allowed");
    await expectDenied(() => reassignPageCredit(as(actors.parentC), first!, "writer", sibling), "outside_family");
    await expectDenied(() => reassignPageCredit(as(admin), first!, "writer", sibling), "staff_not_allowed");
    await expectDenied(() => reassignPageCredit(as(actors.parentA), "no-such-page", "writer", sibling), "not_found");
    expect(await writerOf(first!)).toBe(before);
  });
});
