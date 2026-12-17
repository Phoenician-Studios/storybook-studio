import type { Actor } from "@storybook-studio/policy";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  checkBookForRelease,
  createAssetUpload,
  decideReviewItem,
  InvalidInputError,
  issueAssetDownloadUrl,
  issueReviewPictureUrl,
  moderateAsset,
  moderateBookPictures,
  moderationAllowsDisplay,
  readSignedMedia,
  purgeIdleAiVersions,
  setPageDrawing,
  type AccessContext,
  type AssetImageModerator,
  type Database,
  type MediaBucket,
  type MediaContext,
} from "../../src/access";
import { aiVersion, asset, auditLog, book, contributor as contributorRow, cover, moderationFlag, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, ids, parent, seed } from "./seed";

// Image moderation of stored assets (SS-107), against a local D1 and R2: who
// may run it, what each outcome does, that hidden images are never served to
// the family (only to staff, through the review queue), that a hidden
// picture holds the book's release, and that a reviewer's approval shows it
// again. The moderator is a test double: no vendor is called. The "images"
// are a few synthetic bytes with a PNG signature. Synthetic data only.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;

const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
const media = (): MediaContext => ({ bucket, signingSecret: secret });
const as = (actor: Actor): AccessContext => ({ db, actor });

const bookM = "book-moderation";
const pageM = "page-moderation";
const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);
const staff1: Actor = { kind: "admin", staffId: "staff-1" };

/** A moderator double that answers the same thing every time and counts its calls. */
function moderatorSaying(answer: Awaited<ReturnType<AssetImageModerator["check"]>>, on = true): AssetImageModerator & { calls: { familyId: string }[] } {
  const calls: { familyId: string }[] = [];
  return {
    calls,
    enabledFor: async () => on,
    check: async (_image, scope) => {
      calls.push(scope);
      return answer;
    },
  };
}
const passing = () => moderatorSaying({ outcome: "passed" });
const off = () => moderatorSaying({ outcome: "unavailable", reason: "switched_off" }, false);
const flagging = (category = "violence") => moderatorSaying({ outcome: "flagged", category, severity: "medium" });

/** A ready image in book M made by child A, stored in the local R2. */
async function storedImage(opts: { kind?: "drawing" | "upload"; moderation?: "unchecked" | "held"; bookId?: string | null; byteSize?: number; onPage?: boolean } = {}) {
  const id = crypto.randomUUID();
  const r2Key = `media/${crypto.randomUUID()}`;
  await bucket.put(r2Key, pngBytes.buffer.slice(0), { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
  await db.insert(asset).values({
    id,
    familyId: ids.famA,
    bookId: opts.bookId === undefined ? bookM : opts.bookId,
    kind: opts.kind ?? "drawing",
    status: "ready",
    r2Key,
    contentType: "image/png",
    byteSize: opts.byteSize ?? pngBytes.byteLength,
    createdByChildProfileId: ids.childA,
    moderationStatus: opts.moderation ?? "unchecked",
  });
  if (opts.onPage) await db.update(page).set({ drawingAssetId: id }).where(eq(page.id, pageM));
  return id;
}

async function statusOf(assetId: string) {
  const [row] = await db.select({ s: asset.moderationStatus, at: asset.moderatedAt }).from(asset).where(eq(asset.id, assetId));
  return row;
}

async function imageFlags(assetId: string) {
  return db.select().from(moderationFlag).where(and(eq(moderationFlag.assetId, assetId), eq(moderationFlag.source, "image_moderation")));
}

function tokenOf(url: string): string {
  return url.slice("/media/".length);
}

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
  await db.insert(book).values({ id: bookM, familyId: ids.famA, title: "Synthetic Moderation Book", mode: "kid" });
  await db.insert(page).values({ id: pageM, bookId: bookM, position: 0, text: "Synthetic words" });
});

afterAll(async () => {
  await dispose();
});

describe("moderationAllowsDisplay", () => {
  it("shows passed and (for now) unchecked images; never held or blocked ones", () => {
    expect(moderationAllowsDisplay("passed")).toBe(true);
    expect(moderationAllowsDisplay("unchecked")).toBe(true);
    expect(moderationAllowsDisplay("held")).toBe(false);
    expect(moderationAllowsDisplay("blocked")).toBe(false);
  });
});

describe("moderateAsset: allowed", () => {
  it("the child who made it: a pass marks it passed; the moderator gets the family only for the flag, nothing else", async () => {
    const id = await storedImage();
    const moderator = passing();
    await expect(moderateAsset(as(actors.childA), media(), moderator, id)).resolves.toEqual({ status: "passed" });
    expect(await statusOf(id)).toMatchObject({ s: "passed" });
    expect(moderator.calls).toEqual([{ familyId: ids.famA }]);
  });

  it("the family's parent; an already-decided image isn't checked again", async () => {
    const id = await storedImage();
    await moderateAsset(as(actors.parentA), media(), passing(), id);
    const again = flagging();
    await expect(moderateAsset(as(actors.parentA), media(), again, id)).resolves.toEqual({ status: "passed" });
    expect(again.calls).toHaveLength(0);
  });

  it("while moderation is switched off nothing changes: a canvas drawing stays unchecked and shown, an upload stays held and hidden", async () => {
    const drawing = await storedImage();
    await expect(moderateAsset(as(actors.childA), media(), off(), drawing)).resolves.toEqual({ status: "unchecked" });
    await expect(issueAssetDownloadUrl(as(actors.childA), media(), drawing)).resolves.toMatchObject({ url: expect.stringMatching(/^\/media\//) });

    const upload = await storedImage({ kind: "upload", moderation: "held" });
    await expect(moderateAsset(as(actors.childA), media(), off(), upload)).resolves.toEqual({ status: "held" });
    await expect(issueAssetDownloadUrl(as(actors.childA), media(), upload)).rejects.toBeInstanceOf(InvalidInputError);
    expect(await imageFlags(upload)).toHaveLength(0);
  });

  it("a held upload that passes is shown", async () => {
    const upload = await storedImage({ kind: "upload", moderation: "held" });
    await moderateAsset(as(actors.childA), media(), passing(), upload);
    await expect(issueAssetDownloadUrl(as(actors.childA), media(), upload)).resolves.toBeDefined();
  });

  it("an image too big to check isn't read or sent, isn't passed, and goes to a person (code-review, PR #87)", async () => {
    const id = await storedImage({ moderation: "held", byteSize: 5 * 1024 * 1024 });
    const moderator = passing();
    await expect(moderateAsset(as(actors.childA), media(), moderator, id)).resolves.toEqual({ status: "held" });
    expect(moderator.calls).toHaveLength(0);
    expect(await imageFlags(id)).toMatchObject([{ category: "other", status: "open" }]);
    // Asking again files no second flag.
    await moderateAsset(as(actors.childA), media(), moderator, id);
    expect(await imageFlags(id)).toHaveLength(1);
  });

  it("bytes that aren't the image they claim to be go to a person too; switched off, nothing is filed", async () => {
    const id = await storedImage();
    await moderateAsset(as(actors.childA), media(), moderatorSaying({ outcome: "unavailable", reason: "unsupported_image" }), id);
    expect(await imageFlags(id)).toMatchObject([{ category: "other", status: "open" }]);
    expect(await statusOf(id)).toMatchObject({ s: "unchecked" });

    const quiet = await storedImage({ byteSize: 5 * 1024 * 1024 });
    await moderateAsset(as(actors.childA), media(), off(), quiet);
    expect(await imageFlags(quiet)).toHaveLength(0);
  });

  it("a reviewer passes or blocks an image that went to a person", async () => {
    const pass = await storedImage({ byteSize: 5 * 1024 * 1024 });
    await moderateAsset(as(actors.childA), media(), passing(), pass);
    const [forPass] = await imageFlags(pass);
    await decideReviewItem(as(staff1), { kind: "flag", flagId: forPass!.id, decision: "approve", reasonCode: "no_issue_found" });
    expect(await statusOf(pass)).toMatchObject({ s: "passed" });

    const block = await storedImage({ byteSize: 5 * 1024 * 1024 });
    await moderateAsset(as(actors.childA), media(), passing(), block);
    const [forBlock] = await imageFlags(block);
    await decideReviewItem(as(staff1), { kind: "flag", flagId: forBlock!.id, decision: "block", reasonCode: "unsafe_content" });
    expect(await statusOf(block)).toMatchObject({ s: "blocked" });
    await expect(issueAssetDownloadUrl(as(actors.parentA), media(), block)).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe("moderateAsset: flagged images are hidden and go to the review queue", () => {
  it("blocks it, files one open flag (category, asset, page, book; no content), and stops serving it at once", async () => {
    const id = await storedImage({ onPage: true });
    const before = await issueAssetDownloadUrl(as(actors.parentA), media(), id);
    await expect(moderateAsset(as(actors.childA), media(), flagging("violence"), id)).resolves.toEqual({ status: "blocked" });

    const flags = await imageFlags(id);
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ familyId: ids.famA, bookId: bookM, pageId: pageM, assetId: id, category: "violence", status: "open", aiFeature: null, field: null });

    await expect(issueAssetDownloadUrl(as(actors.parentA), media(), id)).rejects.toBeInstanceOf(InvalidInputError);
    // A URL issued before the block stops working: every request re-reads the row.
    await expect(readSignedMedia(db, media(), tokenOf(before.url))).resolves.toMatchObject({ ok: false, status: 404 });

    // Running it again files no second flag.
    await moderateAsset(as(actors.parentA), media(), flagging("violence"), id);
    expect(await imageFlags(id)).toHaveLength(1);
  });

  it("a category moderation doesn't know is filed as unsafe_image", async () => {
    const id = await storedImage();
    await moderateAsset(as(actors.childA), media(), flagging("something_new"), id);
    expect((await imageFlags(id))[0]).toMatchObject({ category: "unsafe_image", pageId: null });
  });

  it("a hidden picture holds the book's release (generic 'being checked', never the category)", async () => {
    // The page from the first flagged test still shows a blocked drawing, and its flag is open.
    const check = await checkBookForRelease(as(parent(ids.parentA, ids.famA, true)), bookM, "book.approve");
    expect(check).toMatchObject({ cleared: false, otherReview: true });
    expect(JSON.stringify(check)).not.toContain("violence");
  });

  it("a held cover picture holds the release too, even with no flag", async () => {
    await db.insert(book).values({ id: "book-cover-held", familyId: ids.famA, title: "Synthetic Cover Book", mode: "kid" });
    const id = await storedImage({ kind: "upload", moderation: "held", bookId: "book-cover-held" });
    await db.insert(cover).values({ bookId: "book-cover-held", title: "Synthetic", frontImageAssetId: id });
    const check = await checkBookForRelease(as(parent(ids.parentA, ids.famA, true)), "book-cover-held", "book.approve");
    expect(check).toMatchObject({ cleared: false, otherReview: true });
  });
});

describe("staff review of a flagged image", () => {
  it("a reviewer sees the hidden image through the queue only (audited); approving shows it to the family again", async () => {
    const id = await storedImage();
    await moderateAsset(as(actors.childA), media(), flagging("hate"), id);
    const [flag] = await imageFlags(id);
    if (!flag) throw new Error("expected a flag");

    const signed = await issueReviewPictureUrl(as(staff1), media(), { kind: "flag", flagId: flag.id }, id);
    const served = await readSignedMedia(db, media(), tokenOf(signed.url));
    expect(served).toMatchObject({ ok: true, contentType: "image/png" });
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "staffReview.viewContext")).orderBy(desc(auditLog.occurredAt)).limit(1);
    expect(audit).toMatchObject({ familyId: null, actorId: "staff-1" });

    await decideReviewItem(as(staff1), { kind: "flag", flagId: flag.id, decision: "approve", reasonCode: "no_issue_found" });
    expect(await statusOf(id)).toMatchObject({ s: "passed" });
    await expect(issueAssetDownloadUrl(as(actors.parentA), media(), id)).resolves.toBeDefined();
  });

  it("blocking keeps it hidden", async () => {
    const id = await storedImage();
    await moderateAsset(as(actors.childA), media(), flagging("violence"), id);
    const [flag] = await imageFlags(id);
    if (!flag) throw new Error("expected a flag");
    await decideReviewItem(as(staff1), { kind: "flag", flagId: flag.id, decision: "block", reasonCode: "unsafe_content" });
    expect(await statusOf(id)).toMatchObject({ s: "blocked" });
    await expect(issueAssetDownloadUrl(as(actors.parentA), media(), id)).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe("while moderation is on: every picture must have passed (option A, the user's decision)", () => {
  const bookOn = "book-moderation-on";
  const pageOn = "page-moderation-on";
  const pinParent = () => parent(ids.parentA, ids.famA, true);

  it("an unchecked drawing (saved before the switch-on) holds the release only when pictures must pass", async () => {
    await db.insert(book).values({ id: bookOn, familyId: ids.famA, title: "Synthetic Switch-on Book", mode: "kid" });
    const id = await storedImage({ bookId: bookOn });
    await db.insert(page).values({ id: pageOn, bookId: bookOn, position: 0, text: "Synthetic words", drawingAssetId: id });
    expect(await checkBookForRelease(as(pinParent()), bookOn, "book.approve")).toMatchObject({ cleared: true });
    expect(await checkBookForRelease(as(pinParent()), bookOn, "book.approve", { picturesMustPass: true })).toMatchObject({ cleared: false, otherReview: true });
  });

  it("moderateBookPictures checks the book's unchecked pictures; a failed or switched-off check leaves them holding it", async () => {
    await expect(moderateBookPictures(as(pinParent()), media(), off(), bookOn)).resolves.toEqual({ notPassed: 1 });
    const moderator = passing();
    await expect(moderateBookPictures(as(pinParent()), media(), moderator, bookOn)).resolves.toEqual({ notPassed: 0 });
    expect(moderator.calls).toHaveLength(1);
    expect(await checkBookForRelease(as(pinParent()), bookOn, "book.approve", { picturesMustPass: true })).toMatchObject({ cleared: true });
    // Already passed: nothing is sent again.
    const again = passing();
    await expect(moderateBookPictures(as(pinParent()), media(), again, bookOn)).resolves.toEqual({ notPassed: 0 });
    expect(again.calls).toHaveLength(0);
  });

  it("denied: another family's parent, staff, and a missing book look alike", async () => {
    for (const actor of [actors.parentC, staff1]) {
      await expect(moderateBookPictures(as(actor), media(), passing(), bookOn)).rejects.toBeInstanceOf(AccessDeniedError);
    }
    await expect(moderateBookPictures(as(pinParent()), media(), passing(), "no-such-book")).rejects.toBeInstanceOf(AccessDeniedError);
  });
});

describe("Codex, PR #87: superseded drawings and chosen AI pictures", () => {
  const pinParent = () => parent(ids.parentA, ids.famA, true);

  it("a redrawn page's old, blocked drawing stays blocked and in the queue, but no longer holds the book; restoring it holds it again", async () => {
    await db.insert(book).values({ id: "book-redraw", familyId: ids.famA, title: "Synthetic Redraw Book", mode: "kid" });
    const old = await storedImage({ bookId: "book-redraw" });
    await db.insert(page).values({ id: "page-redraw", bookId: "book-redraw", position: 0, text: "Synthetic words", drawingAssetId: old });
    await moderateAsset(as(actors.childA), media(), flagging("violence"), old);
    expect(await checkBookForRelease(as(pinParent()), "book-redraw", "book.approve")).toMatchObject({ cleared: false });

    // The child redraws the page; the old drawing is kept in the page's history.
    const redrawn = await storedImage({ bookId: "book-redraw" });
    await db.update(page).set({ drawingAssetId: redrawn }).where(eq(page.id, "page-redraw"));
    await moderateAsset(as(actors.childA), media(), passing(), redrawn);
    expect(await checkBookForRelease(as(pinParent()), "book-redraw", "book.approve", { picturesMustPass: true })).toMatchObject({ cleared: true });
    expect(await statusOf(old)).toMatchObject({ s: "blocked" });
    expect((await imageFlags(old))[0]).toMatchObject({ status: "open" });

    await db.update(page).set({ drawingAssetId: old }).where(eq(page.id, "page-redraw"));
    expect(await checkBookForRelease(as(pinParent()), "book-redraw", "book.approve")).toMatchObject({ cleared: false });
  });

  it("an unchecked chosen AI version holds a must-pass release, and moderateBookPictures checks it", async () => {
    await db.insert(book).values({ id: "book-chosen", familyId: ids.famA, title: "Synthetic Chosen Book", mode: "kid" });
    const original = await storedImage({ bookId: "book-chosen" });
    await db.update(asset).set({ moderationStatus: "passed" }).where(eq(asset.id, original));
    await db.insert(page).values({ id: "page-chosen", bookId: "book-chosen", position: 0, text: "Synthetic words", drawingAssetId: original });
    // A version from before SS-107: its image is `unchecked`, and it is the page's picture.
    const version = await storedImage({ bookId: "book-chosen" });
    const now = new Date();
    await db.insert(aiVersion).values({
      id: crypto.randomUUID(), familyId: ids.famA, bookId: "book-chosen", pageId: "page-chosen", slot: "drawing", assetId: version, sourceAssetId: original,
      feature: "magic_polish", provider: "synthetic", model: "synthetic-image-model", generatedAt: now, chosenAt: now, idleSince: now, createdAt: now,
    });
    expect(await checkBookForRelease(as(pinParent()), "book-chosen", "book.approve")).toMatchObject({ cleared: true });
    expect(await checkBookForRelease(as(pinParent()), "book-chosen", "book.approve", { picturesMustPass: true })).toMatchObject({ cleared: false });

    const moderator = passing();
    await expect(moderateBookPictures(as(pinParent()), media(), moderator, "book-chosen")).resolves.toEqual({ notPassed: 0 });
    expect(moderator.calls).toHaveLength(1);
    expect(await statusOf(version)).toMatchObject({ s: "passed" });
    expect(await checkBookForRelease(as(pinParent()), "book-chosen", "book.approve", { picturesMustPass: true })).toMatchObject({ cleared: true });
  });
});

describe("Codex, PR #87 round 3: hiding a shown image changes what the book prints", () => {
  async function bookState(bookId: string) {
    const [row] = await db.select({ status: book.status, revision: book.contentRevision }).from(book).where(eq(book.id, bookId));
    return row;
  }

  it("blocking a chosen AI version bumps the revision and sends an approved book back to review; passing an unchecked one doesn't", async () => {
    await db.insert(book).values({ id: "book-rev", familyId: ids.famA, title: "Synthetic Revision Book", mode: "kid" });
    const original = await storedImage({ bookId: "book-rev" });
    await db.insert(page).values({ id: "page-rev", bookId: "book-rev", position: 0, text: "Synthetic words", drawingAssetId: original });
    const version = await storedImage({ bookId: "book-rev" });
    const now = new Date();
    await db.insert(aiVersion).values({
      id: crypto.randomUUID(), familyId: ids.famA, bookId: "book-rev", pageId: "page-rev", slot: "drawing", assetId: version, sourceAssetId: original,
      feature: "magic_polish", provider: "synthetic", model: "synthetic-image-model", generatedAt: now, chosenAt: now, idleSince: now, createdAt: now,
    });
    await db.update(book).set({ status: "approved" }).where(eq(book.id, "book-rev"));
    const before = await bookState("book-rev");

    // Passing the unchecked original changes nothing the book shows.
    await moderateAsset(as(actors.childA), media(), passing(), original);
    expect(await bookState("book-rev")).toEqual(before);

    // Blocking the chosen version does: the page shows the original instead.
    await moderateAsset(as(actors.childA), media(), flagging("violence"), version);
    expect(await bookState("book-rev")).toEqual({ status: "review", revision: (before?.revision ?? 0) + 1 });
  });

  it("an image the book doesn't show (an unchosen version, an old drawing) changes nothing when it is blocked", async () => {
    const loose = await storedImage({ bookId: "book-rev" });
    const before = await bookState("book-rev");
    await moderateAsset(as(actors.childA), media(), flagging("violence"), loose);
    expect(await bookState("book-rev")).toEqual(before);
  });
});

describe("code-review, PR #87: flagged images aren't lost, and one bad picture doesn't stop the rest", () => {
  it("redrawing a page in the same session keeps the flagged drawing and its open flag", async () => {
    await db.insert(book).values({ id: "book-keep", familyId: ids.famA, title: "Synthetic Keep Book", mode: "kid" });
    await db.insert(contributorRow).values({ id: "contrib-keep", bookId: "book-keep", childProfileId: ids.childA, role: "illustrator" });
    const first = await storedImage({ bookId: "book-keep" });
    await db.insert(page).values({ id: "page-keep", bookId: "book-keep", position: 0, text: "Synthetic words", drawingAssetId: first, illustratorContributorId: "contrib-keep" });
    await moderateAsset(as(actors.childA), media(), flagging("sexual_content"), first);
    const second = await storedImage({ bookId: "book-keep" });
    await setPageDrawing(as(actors.childA), bucket, "page-keep", second);
    expect(await statusOf(first)).toMatchObject({ s: "blocked" });
    expect(await imageFlags(first)).toMatchObject([{ status: "open", category: "sexual_content" }]);
  });

  it("the nightly AI-version purge keeps a version whose image has an open flag", async () => {
    await db.insert(book).values({ id: "book-purge", familyId: ids.famA, title: "Synthetic Purge Book", mode: "kid" });
    const original = await storedImage({ bookId: "book-purge" });
    await db.insert(page).values({ id: "page-purge", bookId: "book-purge", position: 0, text: "Synthetic", drawingAssetId: original });
    const long = new Date(Date.UTC(2020, 0, 1));
    const versions = [await storedImage({ bookId: "book-purge" }), await storedImage({ bookId: "book-purge" })];
    for (const v of versions) {
      await db.insert(aiVersion).values({
        id: crypto.randomUUID(), familyId: ids.famA, bookId: "book-purge", pageId: "page-purge", slot: "drawing", assetId: v, sourceAssetId: original,
        feature: "magic_polish", provider: "synthetic", model: "synthetic-image-model", generatedAt: long, chosenAt: null, idleSince: long, createdAt: long,
      });
    }
    await moderateAsset(as(actors.childA), media(), flagging("self_harm"), versions[0]!);
    await purgeIdleAiVersions(as({ kind: "system", job: "retention" }), bucket);
    expect(await statusOf(versions[0]!)).toMatchObject({ s: "blocked" });
    expect(await imageFlags(versions[0]!)).toHaveLength(1);
    expect(await statusOf(versions[1]!)).toBeUndefined();
  });

    it("moderateBookPictures goes on past a picture whose check throws", async () => {
    await db.insert(book).values({ id: "book-many", familyId: ids.famA, title: "Synthetic Many Book", mode: "kid" });
    const a = await storedImage({ bookId: "book-many" });
    const b = await storedImage({ bookId: "book-many" });
    await db.insert(page).values([
      { id: "page-many-1", bookId: "book-many", position: 0, text: "Synthetic", drawingAssetId: a },
      { id: "page-many-2", bookId: "book-many", position: 1, text: "Synthetic", drawingAssetId: b },
    ]);
    let calls = 0;
    const flaky: AssetImageModerator = {
      enabledFor: async () => true,
      check: async () => {
        calls += 1;
        if (calls === 1) throw new Error("synthetic failure");
        return { outcome: "passed" };
      },
    };
    await expect(moderateBookPictures(as(parent(ids.parentA, ids.famA, true)), media(), flaky, "book-many")).resolves.toEqual({ notPassed: 1 });
    expect(calls).toBe(2);
  });
});

describe("moderateAsset: denied", () => {
  async function expectDenied(actor: Actor, reason: string) {
    const id = await storedImage();
    const moderator = passing();
    const error = await moderateAsset(as(actor), media(), moderator, id).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(AccessDeniedError);
    expect((error as AccessDeniedError).reason).toBe(reason);
    expect(moderator.calls).toHaveLength(0);
    expect(await statusOf(id)).toMatchObject({ s: "unchecked" });
  }

  it("a sibling can't run it on another child's picture", () => expectDenied(actors.siblingA, "child_not_allowed"));
  it("a co-author of another book in the family is outside it", () => expectDenied(actors.coAuthorB, "outside_family"));
  it("cross-family: another family's parent", () => expectDenied(actors.parentC, "outside_family"));
  it("staff don't run it", () => expectDenied(staff1, "staff_not_allowed"));

  it("a missing asset looks like someone else's", async () => {
    await expect(moderateAsset(as(actors.parentA), media(), passing(), crypto.randomUUID())).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("a family-level picture (the character library) isn't checked here", async () => {
    const id = await storedImage({ bookId: null });
    await expect(moderateAsset(as(actors.childA), media(), passing(), id)).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("an upload registered through the app starts held, a canvas drawing unchecked", async () => {
    const upload = await createAssetUpload(as(actors.parentA), media(), ids.bookA, { kind: "upload", contentType: "image/png", byteSize: 8 });
    const drawing = await createAssetUpload(as(actors.parentA), media(), ids.bookA, { kind: "drawing", contentType: "image/png", byteSize: 8 });
    expect(await statusOf(upload.assetId)).toMatchObject({ s: "held" });
    expect(await statusOf(drawing.assetId)).toMatchObject({ s: "unchecked" });
  });
});
