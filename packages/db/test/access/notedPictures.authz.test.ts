import type { Actor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  approveBook,
  listNotedPictures,
  moderateAsset,
  NotedPicturesNotSeenError,
  type AccessContext,
  type AssetImageModerator,
  type Database,
  type MediaBucket,
} from "../../src/access";
import { aiVersion, asset, book, cover, moderationFlag, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, ids, parent, seed } from "./seed";

// Pictures image moderation noted for the parent (SS-205), on a local D1 and
// R2: the note is stored with the passed picture and never lost, only the
// family's own parent with the grown-up PIN may list noted pictures, and a
// book can't be approved until the parent was shown each one. The moderator is
// a test double and the "pictures" are bare PNG headers. Synthetic data only.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const parentAPin = parent(ids.parentA, ids.famA, true);
const media = () => ({ bucket, signingSecret: btoa("synthetic-signing-secret-32-bytes!") });
const hardcover = "hardcover_8_5x8_5" as const;

const saying = (answer: Awaited<ReturnType<AssetImageModerator["check"]>>): AssetImageModerator => ({ enabledFor: async () => true, check: async () => answer });
const noting = saying({ outcome: "passed", note: "fantasy_violence" });
const passing = saying({ outcome: "passed" });

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...be32(3000), ...be32(3000), 8, 6, 0, 0, 0, 0, 0, 0, 0]);

async function picture(id: string, values: Partial<typeof asset.$inferInsert> = {}) {
  const r2Key = `media/${crypto.randomUUID()}`;
  await bucket.put(r2Key, png.slice().buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
  await db.insert(asset).values({ id, familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key, contentType: "image/png", createdByChildProfileId: ids.childA, ...values });
  return id;
}
const noted = { moderationStatus: "passed", moderationNote: "fantasy_violence" } as const;
const draw = (pageId: string, assetId: string) => db.update(page).set({ drawingAssetId: assetId }).where(eq(page.id, pageId));
async function chooseVersion(pageId: string, assetId: string, sourceAssetId: string) {
  const now = new Date();
  await db.insert(aiVersion).values({
    id: crypto.randomUUID(), familyId: ids.famA, bookId: ids.bookA, pageId, slot: "drawing", assetId, sourceAssetId,
    feature: "magic_polish", provider: "synthetic", model: "synthetic-image-model", generatedAt: now, chosenAt: now, idleSince: now, createdAt: now,
  });
}
const row = async (id: string) => (await db.select({ status: asset.moderationStatus, note: asset.moderationNote }).from(asset).where(eq(asset.id, id)))[0];
const bookRow = async () => (await db.select({ status: book.status, revision: book.contentRevision }).from(book).where(eq(book.id, ids.bookA)))[0];
const setStatus = (status: "review" | "approved" | "printed") => db.update(book).set({ status }).where(eq(book.id, ids.bookA));
const list = (originalArt = false) => listNotedPictures(as(parentAPin), ids.bookA, "book.approve", { originalArt });

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
}, 60_000);

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(moderationFlag);
  await db.delete(aiVersion);
  await db.delete(cover);
  await db.update(page).set({ drawingAssetId: null, layout: "picture_top" }).where(eq(page.bookId, ids.bookA));
  await db.delete(asset).where(eq(asset.bookId, ids.bookA));
  await db.update(book).set({ status: "review", originalArtSpread: false }).where(eq(book.id, ids.bookA));
});

describe("storing the note", () => {
  it.each(["unchecked", "held"] as const)("a noted %s picture is stored as passed with its note, and no flag is filed", async (moderationStatus) => {
    const id = await picture("a-store", { moderationStatus });
    await expect(moderateAsset(as(actors.childA), media(), noting, id)).resolves.toEqual({ status: "passed" });
    expect(await row(id)).toEqual({ status: "passed", note: "fantasy_violence" });
    expect(await db.select().from(moderationFlag)).toHaveLength(0);
  });

  it("keeps the note when it is checked again, and when a stored-file check finds nothing after an earlier check noted it", async () => {
    const id = await picture("a-repeat");
    await moderateAsset(as(actors.childA), media(), noting, id);
    await moderateAsset(as(actors.parentA), media(), passing, id);
    expect(await row(id)).toEqual({ status: "passed", note: "fantasy_violence" });

    const held = await picture("a-held", { moderationStatus: "held", moderationNote: "fantasy_violence" });
    await moderateAsset(as(actors.childA), media(), passing, held);
    expect(await row(held)).toEqual({ status: "passed", note: "fantasy_violence" });
  });

  it("a plain pass stores no note; a note the app doesn't know isn't passed and goes to a person", async () => {
    const plain = await picture("a-plain");
    await moderateAsset(as(actors.childA), media(), passing, plain);
    expect(await row(plain)).toEqual({ status: "passed", note: null });
    const odd = await picture("a-odd", { moderationStatus: "held" });
    await moderateAsset(as(actors.childA), media(), saying({ outcome: "passed", note: "something_new" }), odd);
    expect(await row(odd)).toEqual({ status: "held", note: null });
    expect(await db.select({ category: moderationFlag.category }).from(moderationFlag)).toEqual([{ category: "other" }]);
  });

  it("noting a picture an approved book shows sends it back to review; one it doesn't show changes nothing", async () => {
    await draw(ids.childPage, await picture("a-late"));
    await setStatus("approved");
    const before = await bookRow();
    await moderateAsset(as(actors.parentA), media(), noting, await picture("a-loose"));
    expect(await bookRow()).toEqual(before);
    await moderateAsset(as(actors.parentA), media(), noting, "a-late");
    expect(await bookRow()).toEqual({ status: "review", revision: (before?.revision ?? 0) + 1 });
  });

  it("a printed book keeps its status", async () => {
    await draw(ids.childPage, await picture("a-printed"));
    await setStatus("printed");
    await moderateAsset(as(actors.parentA), media(), noting, "a-printed");
    expect((await bookRow())?.status).toBe("printed");
  });

  it("goes with its picture", async () => {
    await picture("a-gone", noted);
    await db.delete(asset).where(eq(asset.id, "a-gone"));
    expect(await row("a-gone")).toBeUndefined();
  });
});

describe("listNotedPictures", () => {
  it("allowed: the family's parent with the PIN sees none for a book without notes", async () => {
    await draw(ids.childPage, await picture("p1", { moderationStatus: "passed" }));
    expect(await list()).toEqual([]);
  });

  it("allowed: lists the noted cover, drawings and chosen AI versions the book shows, in order", async () => {
    await draw(ids.childPage, await picture("p1", noted));
    await draw(ids.coAuthorPage, await picture("p2", { moderationStatus: "passed" }));
    await chooseVersion(ids.coAuthorPage, await picture("p2-ai", noted), "p2");
    await db.insert(cover).values({ bookId: ids.bookA, title: "Synthetic", frontImageAssetId: await picture("front", noted) });
    await picture("loose", noted);
    const note = "fantasy_violence";
    expect(await list()).toEqual([
      { assetId: "front", note, place: "cover", page: null, ai: false },
      { assetId: "p1", note, place: "page", page: 1, ai: false },
      { assetId: "p2-ai", note, place: "page", page: 2, ai: true },
    ]);
  });

  it("lists a noted original behind an AI version only with the Original art spread, which prints it", async () => {
    await draw(ids.childPage, await picture("p1", noted));
    await chooseVersion(ids.childPage, await picture("p1-ai", { moderationStatus: "passed" }), "p1");
    expect(await list()).toEqual([]);
    expect(await list(true)).toEqual([{ assetId: "p1", note: "fantasy_violence", place: "original_art", page: 1, ai: false }]);
  });

  it("leaves out a words-only page, which prints no picture, until its layout shows it again (Codex, PR #126)", async () => {
    await draw(ids.childPage, await picture("p1", noted));
    await db.update(page).set({ layout: "text_only" }).where(eq(page.id, ids.childPage));
    expect(await list()).toEqual([]);
    expect((await approveBook(as(parentAPin), bucket, ids.bookA, hardcover)).status).toBe("approved");

    await db.update(page).set({ layout: "picture_top" }).where(eq(page.id, ids.childPage));
    expect((await bookRow())?.status).toBe("review");
    expect(await list()).toMatchObject([{ assetId: "p1", page: 1 }]);
    await expect(approveBook(as(parentAPin), bucket, ids.bookA, hardcover)).rejects.toBeInstanceOf(NotedPicturesNotSeenError);
  });

  it("denied: no PIN, children, co-authors, another family's parent (cross-family), staff and a missing book", async () => {
    await draw(ids.childPage, await picture("p1", noted));
    const denied: [Actor, string][] = [
      [actors.parentA, "grown_up_pin_required"],
      [parent(ids.parentC, ids.famC, true), "outside_family"],
    ];
    for (const [actor, reason] of denied) {
      await expect(listNotedPictures(as(actor), ids.bookA, "book.approve")).rejects.toMatchObject({ name: "AccessDeniedError", reason });
    }
    for (const actor of [actors.childA, actors.childB, parent(ids.parentB, ids.famB, true), { kind: "admin", staffId: "staff-1" } as const]) {
      await expect(listNotedPictures(as(actor), ids.bookA, "book.approve")).rejects.toBeInstanceOf(AccessDeniedError);
    }
    await expect(listNotedPictures(as(parentAPin), "no-such-book", "book.approve")).rejects.toBeInstanceOf(AccessDeniedError);
  });
});

describe("approveBook with noted pictures", () => {
  it("refuses until the approval says every noted picture was shown, then approves", async () => {
    await draw(ids.childPage, await picture("p1", noted));
    await draw(ids.coAuthorPage, await picture("p2", noted));
    for (const seenNotedPictures of [undefined, [], ["p1"], ["p1", "someone-elses"]]) {
      await expect(approveBook(as(parentAPin), bucket, ids.bookA, hardcover, { seenNotedPictures })).rejects.toBeInstanceOf(NotedPicturesNotSeenError);
    }
    expect((await bookRow())?.status).toBe("review");
    expect((await approveBook(as(parentAPin), bucket, ids.bookA, hardcover, { seenNotedPictures: ["p1", "p2"] })).status).toBe("approved");
  });

  it("asks for the originals too when the approval adds the Original art spread", async () => {
    await draw(ids.childPage, await picture("p1", noted));
    await chooseVersion(ids.childPage, await picture("p1-ai", { moderationStatus: "passed" }), "p1");
    await expect(approveBook(as(parentAPin), bucket, ids.bookA, hardcover, { originalArt: true })).rejects.toBeInstanceOf(NotedPicturesNotSeenError);
    expect((await approveBook(as(parentAPin), bucket, ids.bookA, hardcover)).status).toBe("approved");
  });

  it("a book without noted pictures is approved as before", async () => {
    await draw(ids.childPage, await picture("p1", { moderationStatus: "passed" }));
    expect((await approveBook(as(parentAPin), bucket, ids.bookA, hardcover)).status).toBe("approved");
  });
});
