import type { Actor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, getCover, updateCoverText, type AccessContext, type Database } from "../../src/access";
import { auditLog, book, cover } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// The cover designer's read (SS-91), against a local D1: `getCover` is
// `book.read`, returns the cover's words and the pages' layouts, and never
// the author image. Saving is `updateCoverText` (tested in storyText.authz.test.ts).
// Synthetic text only.

let db: Database;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const admin: Actor = { kind: "admin", staffId: "staff-1" };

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
  await db.delete(cover);
  await db.update(book).set({ title: "Synthetic Book A" }).where(eq(book.id, ids.bookA));
});

describe("getCover", () => {
  it("shows the book's title and empty fields before the cover is saved, with the pages' layouts in order and the default theme", async () => {
    const view = await getCover(as(actors.childA), ids.bookA);
    expect(view).toEqual({ bookId: ids.bookA, title: "Synthetic Book A", bookTitle: "Synthetic Book A", backBlurb: null, dedication: null, pageLayouts: ["picture_top", "picture_top"], themeId: "night_sky" });
  });

  it("returns the saved words exactly as written, to the child and the parent", async () => {
    await updateCoverText(as(actors.childA), ids.bookA, { title: "  Pip teh Brave ", backBlurb: "A synthetic blurb.", dedication: "For Testgran" });
    for (const actor of [actors.childA, actors.parentA]) {
      expect(await getCover(as(actor), ids.bookA)).toMatchObject({ title: "  Pip teh Brave ", backBlurb: "A synthetic blurb.", dedication: "For Testgran" });
    }
    expect(Object.keys(await getCover(as(actors.parentA), ids.bookA))).not.toContain("authorImageAssetId");
    // A cleared cover title stays cleared; the book's title comes along for the print fallback.
    await updateCoverText(as(actors.childA), ids.bookA, { title: "" });
    expect(await getCover(as(actors.childA), ids.bookA)).toMatchObject({ title: "", bookTitle: "Synthetic Book A" });
  });

  it("denies other families, staff and missing books", async () => {
    await expectDenied(() => getCover(as(actors.parentC), ids.bookA), "outside_family");
    await expectDenied(() => getCover(as(actors.childB), ids.bookA), "outside_family");
    await expectDenied(() => getCover(as(admin), ids.bookA), "staff_not_allowed");
    await expectDenied(() => getCover(as(actors.parentA), "no-such-book"), "not_found");
  });

  it("denies the family's own child once parental consent is withdrawn", async () => {
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expectDenied(() => getCover(as(actors.childA), ids.bookA), "consent_required");
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
  });
});
