import type { Actor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, InvalidInputError, setPageDrawing, type AccessContext, type Database, type MediaBucket } from "../../src/access";
import { aiVersion, asset, auditLog, book, family, mediaDeletion, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, revoke, seed } from "./seed";

// Putting a drawing on a page (SS-73 step 4), against a local D1 and R2:
// `page.update` on the page, only a ready drawing of the same book, and the
// drawing it replaces is deleted with its object unless the family is on
// legal hold. Synthetic bytes only: no real drawings.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

const auditCount = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;
const drawingOf = async (pageId: string) => (await db.select({ d: page.drawingAssetId }).from(page).where(eq(page.id, pageId)))[0]?.d ?? null;

async function drawing(id: string, opts: { bookId?: string; familyId?: string; kind?: "drawing" | "upload"; status?: "ready" | "pending" } = {}) {
  const r2Key = `media/${crypto.randomUUID()}`;
  await db.insert(asset).values({
    id,
    familyId: opts.familyId ?? ids.famA,
    bookId: opts.bookId ?? ids.bookA,
    kind: opts.kind ?? "drawing",
    status: opts.status ?? "ready",
    r2Key,
    contentType: "image/png",
  });
  await bucket.put(r2Key, png.buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
  return r2Key;
}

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
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(aiVersion);
  await db.update(page).set({ drawingAssetId: null });
  await db.delete(asset);
  await db.delete(mediaDeletion);
  await db.update(family).set({ legalHold: false });
});

describe("setPageDrawing", () => {
  it("lets the child credited on the page put their drawing on it, and marks the book edited", async () => {
    await drawing("d1");
    const before = (await db.select({ at: book.lastEditedAt }).from(book).where(eq(book.id, ids.bookA)))[0]?.at;
    expect(await setPageDrawing(as(actors.childA), bucket, ids.childPage, "d1")).toEqual({ pageId: ids.childPage, drawingAssetId: "d1" });
    expect(await drawingOf(ids.childPage)).toBe("d1");
    const after = (await db.select({ at: book.lastEditedAt }).from(book).where(eq(book.id, ids.bookA)))[0]?.at;
    expect(after!.getTime()).toBeGreaterThanOrEqual(before!.getTime());
  });

  it("the first picture credits whoever draws it; replacing it keeps the credit (SS-88)", async () => {
    const illustratorOf = async () =>
      (await db.select({ i: page.illustratorContributorId }).from(page).where(eq(page.id, ids.childPage)))[0]?.i ?? null;
    const original = await illustratorOf();
    await db.update(page).set({ illustratorContributorId: null }).where(eq(page.id, ids.childPage));
    try {
      await drawing("d-first");
      await drawing("d-parent");
      await setPageDrawing(as(actors.childA), bucket, ids.childPage, "d-first");
      expect(await illustratorOf()).toBe("contrib-child-a-illustrator");
      await setPageDrawing(as(actors.parentA), bucket, ids.childPage, "d-parent");
      expect(await illustratorOf()).toBe("contrib-child-a-illustrator");
    } finally {
      await db.update(page).set({ illustratorContributorId: original }).where(eq(page.id, ids.childPage));
    }
  });

  it("replaces the drawing, deleting the old file and its object", async () => {
    const oldKey = await drawing("d-old");
    await drawing("d-new");
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "d-old");
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "d-new");
    expect(await drawingOf(ids.childPage)).toBe("d-new");
    expect(await db.select().from(asset).where(eq(asset.id, "d-old"))).toHaveLength(0);
    expect(await bucket.get(oldKey)).toBeNull();
    expect(await db.select().from(mediaDeletion)).toHaveLength(0);
  });

  it("saving the same drawing again keeps it", async () => {
    await drawing("d1");
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "d1");
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "d1");
    expect(await db.select().from(asset).where(eq(asset.id, "d1"))).toHaveLength(1);
  });

  it("on legal hold, keeps the replaced drawing and its object", async () => {
    const oldKey = await drawing("d-old");
    await drawing("d-new");
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "d-old");
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "d-new");
    expect(await db.select().from(asset).where(eq(asset.id, "d-old"))).toHaveLength(1);
    expect(await bucket.get(oldKey)).not.toBeNull();
  });

  it("refuses an asset that isn't a ready drawing of this book, or is on another page", async () => {
    await drawing("pending", { status: "pending" });
    await drawing("raw", { kind: "upload" });
    await drawing("other-book", { bookId: ids.bookA2 });
    await drawing("used");
    await setPageDrawing(as(actors.parentA), bucket, ids.coAuthorPage, "used");
    for (const id of ["pending", "raw", "other-book", "used", "no-such-asset", ""]) {
      await expect(setPageDrawing(as(actors.childA), bucket, ids.childPage, id)).rejects.toBeInstanceOf(InvalidInputError);
    }
    expect(await drawingOf(ids.childPage)).toBeNull();
  });

  it("refuses an AI version's file, keeping the child's original on the page", async () => {
    await drawing("original");
    await drawing("ai-file");
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "original");
    await db.insert(aiVersion).values({
      id: "v1",
      familyId: ids.famA,
      bookId: ids.bookA,
      pageId: ids.childPage,
      slot: "drawing",
      assetId: "ai-file",
      sourceAssetId: "original",
      feature: "magic_polish",
      provider: "synthetic",
      model: "synthetic-image-model",
      generatedAt: new Date(),
      idleSince: new Date(),
    });
    await expect(setPageDrawing(as(actors.childA), bucket, ids.childPage, "ai-file")).rejects.toBeInstanceOf(InvalidInputError);
    expect(await drawingOf(ids.childPage)).toBe("original");
    expect(await db.select().from(asset).where(eq(asset.id, "original"))).toHaveLength(1);
  });

  it("denies other families, a child not credited on the page, staff and missing pages, changing nothing", async () => {
    await drawing("d1");
    await expectDenied(() => setPageDrawing(as(actors.parentC), bucket, ids.childPage, "d1"), "outside_family");
    await expectDenied(() => setPageDrawing(as(actors.childB), bucket, ids.childPage, "d1"), "outside_family");
    await expectDenied(() => setPageDrawing(as(actors.siblingA), bucket, ids.childPage, "d1"), "not_a_contributor");
    await expectDenied(() => setPageDrawing(as(admin), bucket, ids.childPage, "d1"), "staff_not_allowed");
    await expectDenied(() => setPageDrawing(as(actors.parentA), bucket, "no-such-page", "d1"), "not_found");
    expect(await drawingOf(ids.childPage)).toBeNull();
  });

  it("denies the family's child once parental consent is withdrawn", async () => {
    await drawing("d1");
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expectDenied(() => setPageDrawing(as(actors.childA), bucket, ids.childPage, "d1"), "consent_required");
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
    expect(await drawingOf(ids.childPage)).toBeNull();
  });
});
