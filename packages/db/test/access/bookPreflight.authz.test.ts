import type { Actor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, InvalidInputError, getBookPreflight, type AccessContext, type Database, type MediaBucket } from "../../src/access";
import { aiVersion, asset, auditLog, cover, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// The print checks (SS-95), against a local D1 and R2: `getBookPreflight` is
// `book.read`, measures the picture each page shows from its file's header
// (the child's drawing as a whole page, a chosen AI version fitted to its box)
// and returns codes and page numbers only. Synthetic bytes only: each
// "picture" is a bare PNG header with made-up dimensions.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const hardcover = "hardcover_8_5x8_5" as const;

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const pngHeader = (w: number, h: number) =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...be32(w), ...be32(h), 8, 6, 0, 0, 0, 0, 0, 0, 0]);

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

async function picture(id: string, bytes: Uint8Array): Promise<void> {
  const r2Key = `media/${crypto.randomUUID()}`;
  await db.insert(asset).values({ id, familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key, contentType: "image/png" });
  await bucket.put(r2Key, bytes.slice().buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
}

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
}, 60_000);

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(aiVersion);
  await db.delete(cover);
  await db.update(page).set({ drawingAssetId: null, layout: "picture_top" }).where(eq(page.bookId, ids.bookA));
  await db.delete(asset).where(eq(asset.bookId, ids.bookA));
});

describe("getBookPreflight", () => {
  it("passes whole-page drawings at 300 DPI, for the child and the parent", async () => {
    // The hardcover page with bleed is 8.75 in square: 2625 px at 300 DPI.
    await picture("d-1", pngHeader(2625, 2625));
    await picture("d-2", pngHeader(2625, 2625));
    await db.update(page).set({ drawingAssetId: "d-1" }).where(eq(page.id, ids.childPage));
    await db.update(page).set({ drawingAssetId: "d-2" }).where(eq(page.id, ids.coAuthorPage));
    for (const actor of [actors.childA, actors.parentA]) {
      const view = await getBookPreflight(as(actor), bucket, ids.bookA, hardcover);
      expect(view).toEqual({
        bookId: ids.bookA,
        product: hardcover,
        result: { issues: [], passed: ["page_count", "picture_resolution", "text_edge", "empty_pages"], printedPages: 24, approvable: true },
        originalArtPages: [],
      });
    }
  });

  it("measures each page's shown picture, and the cover, from the file's header", async () => {
    // Drawn for the 8 in softcover: 2475 px over the hardcover's 8.75 in is 282 DPI.
    await picture("d-1", pngHeader(2475, 2475));
    await picture("d-orig", pngHeader(2625, 2625));
    // A chosen AI version, 1024 px square, fitted to the picture_top box (8.75 in wide): 117 DPI.
    await picture("d-ai", pngHeader(1024, 1024));
    await db.update(page).set({ drawingAssetId: "d-1" }).where(eq(page.id, ids.childPage));
    await db.update(page).set({ drawingAssetId: "d-orig" }).where(eq(page.id, ids.coAuthorPage));
    const t = new Date();
    await db.insert(aiVersion).values({ familyId: ids.famA, bookId: ids.bookA, pageId: ids.coAuthorPage, slot: "drawing", assetId: "d-ai", sourceAssetId: "d-orig", feature: "magic_polish", provider: "synthetic", model: "synthetic-model", generatedAt: t, chosenAt: t, idleSince: t });
    await picture("c-1", new TextEncoder().encode("not a picture header"));
    await db.insert(cover).values({ bookId: ids.bookA, title: "Synthetic", frontImageAssetId: "c-1" });

    const { result } = await getBookPreflight(as(actors.parentA), bucket, ids.bookA, hardcover);
    expect(result.issues).toEqual([
      { check: "picture_resolution", code: "low_resolution", severity: "warning", page: 1, dpi: 282 },
      { check: "picture_resolution", code: "very_low_resolution", severity: "blocking", page: 2, dpi: 117 },
      { check: "picture_resolution", code: "unknown_resolution", severity: "warning", page: "cover" },
    ]);
    expect(result.approvable).toBe(false);
    // The same softcover drawing is exactly 300 DPI on the softcover.
    const soft = await getBookPreflight(as(actors.parentA), bucket, ids.bookA, "softcover_8x8");
    expect(soft.result.issues.filter((i) => i.page === 1)).toEqual([]);
  });

  it("finds pages with neither words nor a picture, and words an all-picture layout hides", async () => {
    await db.update(page).set({ text: "" }).where(eq(page.id, ids.childPage));
    await db.update(page).set({ layout: "full_bleed" }).where(eq(page.id, ids.coAuthorPage));
    try {
      const { result } = await getBookPreflight(as(actors.childA), bucket, ids.bookA, hardcover);
      expect(result.issues.map((i) => [i.code, i.page])).toEqual([
        ["empty_page", 1],
        ["words_not_printed", 2],
        ["empty_page", 2],
      ]);
      expect(result.approvable).toBe(true);
      expect(JSON.stringify(result)).not.toContain("Synthetic");
    } finally {
      await db.update(page).set({ text: "Synthetic child text" }).where(eq(page.id, ids.childPage));
    }
  });

  it("with the Original art spread, checks the kept original of each page that prints an AI version (SS-131)", async () => {
    await picture("d-1", pngHeader(2625, 2625));
    // Page 2's kept original is tiny; the AI version it prints is full size.
    await picture("d-orig", pngHeader(120, 120));
    await picture("d-ai", pngHeader(4096, 4096));
    await db.update(page).set({ drawingAssetId: "d-1" }).where(eq(page.id, ids.childPage));
    await db.update(page).set({ drawingAssetId: "d-orig" }).where(eq(page.id, ids.coAuthorPage));
    const t = new Date();
    await db.insert(aiVersion).values({ familyId: ids.famA, bookId: ids.bookA, pageId: ids.coAuthorPage, slot: "drawing", assetId: "d-ai", sourceAssetId: "d-orig", feature: "magic_polish", provider: "synthetic", model: "synthetic-model", generatedAt: t, chosenAt: t, idleSince: t });

    const without = await getBookPreflight(as(actors.parentA), bucket, ids.bookA, hardcover);
    expect(without.result.issues).toEqual([]);
    // The screen can offer the spread: page 2 prints an AI version.
    expect(without.originalArtPages).toEqual([2]);
    const withArt = await getBookPreflight(as(actors.parentA), bucket, ids.bookA, hardcover, { originalArt: true });
    // Only page 2 has an original in the spread; page 1 shows its own drawing.
    expect(withArt.result.issues).toEqual([expect.objectContaining({ check: "picture_resolution", code: "very_low_resolution", severity: "blocking", page: 2, part: "original_art" })]);
    expect(withArt.result.approvable).toBe(false);

    // Regression (Codex review on PR #118): a words-only page keeps its pictures but prints none,
    // so its original isn't in the spread, and can't block the approval.
    await db.update(page).set({ layout: "text_only" }).where(eq(page.id, ids.coAuthorPage));
    const wordsOnly = await getBookPreflight(as(actors.parentA), bucket, ids.bookA, hardcover, { originalArt: true });
    expect(wordsOnly.result.issues.filter((i) => i.part === "original_art")).toEqual([]);
    expect(wordsOnly.originalArtPages).toEqual([]);
  });

  it("refuses an unknown format", async () => {
    await expect(getBookPreflight(as(actors.parentA), bucket, ids.bookA, "poster" as never)).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("denies other families, staff and missing books", async () => {
    await expectDenied(() => getBookPreflight(as(actors.parentC), bucket, ids.bookA, hardcover), "outside_family");
    await expectDenied(() => getBookPreflight(as(actors.childB), bucket, ids.bookA, hardcover), "outside_family");
    await expectDenied(() => getBookPreflight(as(admin), bucket, ids.bookA, hardcover), "staff_not_allowed");
    await expectDenied(() => getBookPreflight(as(actors.parentA), bucket, "no-such-book", hardcover), "not_found");
  });

  it("denies the family's own child once parental consent is withdrawn", async () => {
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expectDenied(() => getBookPreflight(as(actors.childA), bucket, ids.bookA, hardcover), "consent_required");
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
  });
});
