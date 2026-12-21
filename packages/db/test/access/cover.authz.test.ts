import type { Actor } from "@storybook-studio/policy";
import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, getCover, updateCoverText, type AccessContext, type Database } from "../../src/access";
import { aiVersion, asset, auditLog, book, cover, page } from "../../src/schema";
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
    expect(view).toEqual({ bookId: ids.bookA, title: "Synthetic Book A", bookTitle: "Synthetic Book A", backBlurb: null, dedication: null, pageLayouts: ["picture_top", "picture_top"], originalArtCount: 0, themeId: "night_sky" });
  });

  // SS-201: the cover designer plans the spine with the "Original art" spread (SS-131) when the
  // book prints with it, counting the pages print would put in it. Only a count comes back.
  describe("the Original art spread's size", () => {
    async function aiVersionOnChildPage(): Promise<void> {
      await db.insert(asset).values([
        { id: "cover-d-child", familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key: "media/cover-d-child", contentType: "image/png" },
        { id: "cover-d-ai", familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key: "media/cover-d-ai", contentType: "image/png" },
      ]);
      await db.update(page).set({ drawingAssetId: "cover-d-child" }).where(eq(page.id, ids.childPage));
      const t = new Date();
      await db.insert(aiVersion).values({ familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, slot: "drawing", assetId: "cover-d-ai", sourceAssetId: "cover-d-child", feature: "magic_polish", provider: "synthetic", model: "synthetic-model", generatedAt: t, chosenAt: t, idleSince: t });
    }

    afterEach(async () => {
      await db.delete(aiVersion);
      await db.update(page).set({ drawingAssetId: null, layout: "picture_top" }).where(eq(page.bookId, ids.bookA));
      await db.delete(asset).where(inArray(asset.id, ["cover-d-child", "cover-d-ai"]));
      await db.update(book).set({ originalArtSpread: false }).where(eq(book.id, ids.bookA));
    });

    it("counts each page that prints an AI version when the grown-up chose the spread, and nothing else", async () => {
      await aiVersionOnChildPage();
      expect((await getCover(as(actors.childA), ids.bookA)).originalArtCount).toBe(0);
      await db.update(book).set({ originalArtSpread: true }).where(eq(book.id, ids.bookA));
      const view = await getCover(as(actors.childA), ids.bookA);
      expect(view.originalArtCount).toBe(1);
      expect(JSON.stringify(view)).not.toContain("media/cover-d-");
      // A words-only page prints no picture, so print leaves its original out of the spread too.
      await db.update(page).set({ layout: "text_only" }).where(eq(page.id, ids.childPage));
      expect((await getCover(as(actors.parentA), ids.bookA)).originalArtCount).toBe(0);
    });

    it("counts nothing for a page that shows the child's own drawing", async () => {
      await aiVersionOnChildPage();
      await db.update(aiVersion).set({ chosenAt: null });
      await db.update(book).set({ originalArtSpread: true }).where(eq(book.id, ids.bookA));
      expect((await getCover(as(actors.parentA), ids.bookA)).originalArtCount).toBe(0);
    });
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
