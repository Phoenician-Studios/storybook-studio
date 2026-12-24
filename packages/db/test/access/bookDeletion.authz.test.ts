import type { Actor } from "@storybook-studio/policy";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, BookOnOrderError, deleteBook, DeletionOnHoldError, type AccessContext, type Database, type MediaBucket } from "../../src/access";
import { asset, auditLog, book, bookRoomDeletion, childProfile, contributor, dataExport, family, mediaDeletion, order, orderItem, page, storyPlan } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, ids, revoke, seed } from "./seed";

// Authorization tests for deleting a book (SS-230) against a local D1 and R2:
// the family's parent with the grown-up PIN only; everything in the book goes,
// R2 objects included; other books stay. Synthetic data only.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;

const as = (actor: Actor): AccessContext => ({ db, actor });
const withPin = (actor: Actor): Actor => (actor.kind === "parent" ? { ...actor, grownUpPinVerified: true } : actor);
const parentA = withPin(actors.parentA);
const bk = "book-del";
const other = "book-keep";
const key = (n: number) => `media/00000000-0000-4000-8000-0000000009${String(n).padStart(2, "0")}`;
const zip = "export/00000000-0000-4000-8000-000000000990";

const exists = async (id: string) => (await db.select({ id: book.id }).from(book).where(eq(book.id, id))).length === 1;
const put = (k: string) => bucket.put(k, new Uint8Array([1]).buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });

beforeEach(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
  for (const [i, id] of [bk, other].entries()) {
    await db.insert(book).values({ id, familyId: ids.famA, title: "Synthetic book", mode: "kid" });
    await db.insert(contributor).values({ id: `c-${id}`, bookId: id, childProfileId: ids.childA, role: "writer" });
    await db.insert(asset).values({ id: `a-${id}`, familyId: ids.famA, bookId: id, kind: "drawing", status: "ready", r2Key: key(i), contentType: "image/png", createdByChildProfileId: ids.childA });
    await db.insert(page).values({ id: `p-${id}`, bookId: id, position: 0, text: "Synthetic words", writerContributorId: `c-${id}`, drawingAssetId: `a-${id}` });
    await db.insert(storyPlan).values({ bookId: id, structure: "junior_spine", answers: {} });
    await put(key(i));
  }
});

afterEach(async () => {
  await dispose();
});

describe("deleteBook", () => {
  it.each(["draft", "review", "approved", "printed"] as const)("allowed: the parent with the PIN deletes a %s book and its files, and nothing else", async (status) => {
    await db.update(book).set({ status }).where(eq(book.id, bk));
    expect(await deleteBook(as(parentA), { bucket }, bk)).toEqual({ pages: 1, files: 1, filesPending: 0 });

    expect(await exists(bk)).toBe(false);
    for (const [table, column] of [[page, page.bookId], [asset, asset.bookId], [contributor, contributor.bookId], [storyPlan, storyPlan.bookId]] as const) {
      expect(await db.select().from(table).where(eq(column, bk))).toEqual([]);
      expect(await db.select().from(table).where(eq(column, other))).toHaveLength(1);
    }
    expect(await bucket.get(key(0))).toBeNull();
    expect(await bucket.get(key(1))).not.toBeNull();
    expect(await exists(other)).toBe(true);
    expect(await db.select().from(childProfile).where(eq(childProfile.id, ids.childA))).toHaveLength(1);
    // The live editing room is queued for the nightly wipe.
    expect(await db.select().from(bookRoomDeletion).where(eq(bookRoomDeletion.bookId, bk))).toHaveLength(1);

    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.action, "book.deleted"), eq(auditLog.resourceId, bk)));
    expect(audit).toMatchObject({ familyId: ids.famA, actorType: "parent", actorId: actors.parentA.parentUserId, metadata: { pages: 1, files: 1 } });
    expect(JSON.stringify(audit)).not.toContain("Synthetic");
    await expect(deleteBook(as(parentA), { bucket }, bk)).rejects.toMatchObject({ reason: "not_found" });
  });

  it("the family's download ZIP goes too, since it holds the book's drawings", async () => {
    const now = new Date();
    await db.insert(dataExport).values({ id: "x-1", familyId: ids.famA, r2Key: zip, byteSize: 1, createdAt: now, expiresAt: new Date(now.getTime() + 1000) });
    await put(zip);
    await deleteBook(as(parentA), { bucket }, bk);
    expect(await db.select().from(dataExport).where(eq(dataExport.familyId, ids.famA))).toEqual([]);
    expect(await bucket.get(zip)).toBeNull();
  });

  it("allowed after consent is withdrawn: a parent can always delete", async () => {
    await revoke(db, ids.famA, "vpc", actors.parentA.parentUserId);
    await deleteBook(as(parentA), { bucket }, bk);
    expect(await exists(bk)).toBe(false);
  });

  it.each([
    ["the parent without the grown-up PIN", actors.parentA, "grown_up_pin_required"],
    ["the child who made it", actors.childA, "child_not_allowed"],
    ["another family's parent", withPin(actors.parentC), "outside_family"],
    ["a co-author of another book", withPin(actors.coAuthorB), "outside_family"],
  ])("denied: %s", async (_who, actor, reason) => {
    const error = await deleteBook(as(actor), { bucket }, bk).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AccessDeniedError);
    expect(error).toMatchObject({ reason });
    expect(await exists(bk)).toBe(true);
    expect(await bucket.get(key(0))).not.toBeNull();
  });

  it("denied: an invited co-author can't delete the book they work on", async () => {
    await expect(deleteBook(as(withPin(actors.coAuthorB)), { bucket }, ids.bookA)).rejects.toMatchObject({ reason: "co_author_not_allowed" });
    expect(await exists(ids.bookA)).toBe(true);
  });

  it("a legal hold keeps the book, without saying why", async () => {
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    await expect(deleteBook(as(parentA), { bucket }, bk)).rejects.toBeInstanceOf(DeletionOnHoldError);
    expect(await exists(bk)).toBe(true);
    expect(await bucket.get(key(0))).not.toBeNull();
  });

  it("a paid copy that hasn't shipped keeps the book; once shipped it can go, and the order stays", async () => {
    await db.insert(order).values({ id: "o-1", familyId: ids.famA, status: "paid" });
    await db.insert(orderItem).values({ id: "oi-1", orderId: "o-1", bookId: bk, product: "softcover_8x8", unitPriceCents: 100 });
    await expect(deleteBook(as(parentA), { bucket }, bk)).rejects.toBeInstanceOf(BookOnOrderError);
    expect(await exists(bk)).toBe(true);
    await db.update(order).set({ status: "shipped" }).where(eq(order.id, "o-1"));
    await deleteBook(as(parentA), { bucket }, bk);
    expect(await db.select({ bookId: orderItem.bookId }).from(orderItem).where(eq(orderItem.id, "oi-1"))).toEqual([{ bookId: null }]);
  });

  it("when R2 fails, the book is gone and its files stay queued for the nightly purge", async () => {
    const failing: MediaBucket = { get: (k) => bucket.get(k), put: (...a) => bucket.put(...a), delete: () => Promise.reject(new Error("synthetic R2 outage")) };
    expect(await deleteBook(as(parentA), { bucket: failing }, bk)).toEqual({ pages: 1, files: 1, filesPending: 1 });
    expect(await exists(bk)).toBe(false);
    expect((await db.select().from(mediaDeletion)).map((r) => r.r2Key)).toEqual([key(0)]);
  });
});
