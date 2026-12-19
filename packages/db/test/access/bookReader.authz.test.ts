import type { Actor, SystemActor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, getBookForReading, listReadAloudPages, updatePageText, type AccessContext, type Database } from "../../src/access";
import { auditLog, book, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// The web flipbook viewer's reads (SS-102), against a local D1: which books
// count as approved, that a change sends an approved book back out of the
// viewer, and who is offered read-aloud on which page. Synthetic data only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const printJob: SystemActor = { kind: "system", job: "print" };
const viewing = { staffId: "staff-1", viewId: "view-1" } as const;
const auditCount = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;
const setStatus = (status: "draft" | "review" | "approved" | "printed") => db.update(book).set({ status }).where(eq(book.id, ids.bookA));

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
  await db.update(page).set({ text: "Synthetic child text" }).where(eq(page.id, ids.childPage));
  await setStatus("draft");
  await grant(db, ids.famA, ["ai_features"], ids.parentA);
});

describe("getBookForReading", () => {
  it("allowed: the family's parent and children and an invited co-author read the book; only approved and printed count as approved", async () => {
    for (const status of ["draft", "review"] as const) {
      await setStatus(status);
      expect(await getBookForReading(as(actors.parentA), ids.bookA)).toMatchObject({ id: ids.bookA, status, approved: false });
    }
    for (const status of ["approved", "printed"] as const) {
      await setStatus(status);
      for (const actor of [actors.parentA, actors.childA, actors.siblingA, actors.coAuthorB]) {
        expect(await getBookForReading(as(actor), ids.bookA)).toMatchObject({ id: ids.bookA, title: "Synthetic Book A", status, approved: true });
      }
    }
  });

  it("a change to the book's words sends an approved book back to review: no longer approved, at a new revision", async () => {
    await setStatus("approved");
    const before = await getBookForReading(as(actors.childA), ids.bookA);
    expect(before.approved).toBe(true);
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic child text, changed");
    const after = await getBookForReading(as(actors.childA), ids.bookA);
    expect(after).toMatchObject({ status: "review", approved: false });
    expect(after.contentRevision).toBeGreaterThan(before.contentRevision);
  });

  it("allowed: a staff view reads it as the person viewed (view-only)", async () => {
    await setStatus("approved");
    expect((await getBookForReading(as({ ...actors.parentA, staffView: viewing }), ids.bookA)).approved).toBe(true);
  });

  it("denied, and audited: another family, a child of another family, staff, a job and a missing book", async () => {
    await setStatus("approved");
    await expectDenied(() => getBookForReading(as(actors.parentC), ids.bookA), "outside_family");
    await expectDenied(() => getBookForReading(as(actors.childB), ids.bookA), "outside_family");
    await expectDenied(() => getBookForReading(as(admin), ids.bookA), "staff_not_allowed");
    await expectDenied(() => getBookForReading(as(printJob), ids.bookA), "system_not_allowed");
    await expect(getBookForReading(as(actors.parentA), "no-such-book")).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("denied: a child once the family has withdrawn consent", async () => {
    await setStatus("approved");
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expectDenied(() => getBookForReading(as(actors.childA), ids.bookA), "consent_required");
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
  });
});

describe("listReadAloudPages", () => {
  it("allowed: the parent on every page, the child who works on the book on the pages they may change, a co-author on their own page only", async () => {
    expect(await listReadAloudPages(as(actors.parentA), ids.bookA)).toEqual([ids.childPage, ids.coAuthorPage]);
    expect(await listReadAloudPages(as(actors.childA), ids.bookA)).toContain(ids.childPage);
    expect(await listReadAloudPages(as(actors.coAuthorB), ids.bookA)).toEqual([ids.coAuthorPage]);
  });

  it("no pages, and no audit row, for someone who may read the book but not use AI on it: a sibling who isn't on the book, a staff view", async () => {
    const before = await auditCount();
    expect(await listReadAloudPages(as(actors.siblingA), ids.bookA)).toEqual([]);
    expect(await listReadAloudPages(as({ ...actors.parentA, staffView: viewing }), ids.bookA)).toEqual([]);
    expect(await listReadAloudPages(as({ ...actors.childA, staffView: viewing }), ids.bookA)).toEqual([]);
    expect(await auditCount()).toBe(before);
  });

  it("no pages without the family's AI helpers consent", async () => {
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    expect(await listReadAloudPages(as(actors.parentA), ids.bookA)).toEqual([]);
    expect(await listReadAloudPages(as(actors.childA), ids.bookA)).toEqual([]);
  });

  it("denied, and audited: another family, staff and a job", async () => {
    await expectDenied(() => listReadAloudPages(as(actors.parentC), ids.bookA), "outside_family");
    await expectDenied(() => listReadAloudPages(as(admin), ids.bookA), "staff_not_allowed");
    await expectDenied(() => listReadAloudPages(as(printJob), ids.bookA), "system_not_allowed");
  });
});
