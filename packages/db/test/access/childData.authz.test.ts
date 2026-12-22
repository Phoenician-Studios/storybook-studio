import type { Actor, SystemActor } from "@storybook-studio/policy";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  deleteChildProfile,
  exportChildData,
  getChildDataOverview,
  purgeDeletedMedia,
  type AccessContext,
  type Database,
  type MediaBucket,
} from "../../src/access";
import { aiUseLog, asset, auditLog, book, childProfile, consentRecord, contributor, family, mediaDeletion, page, parentUser, shareLink, shareLinkView } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, child, grant, ids, parent, revoke, seed } from "./seed";

// Authorization tests for the privacy dashboard (SS-66) against a local D1
// and a local R2: reviewing each child's data, deleting a child's profile with
// everything linked to it (R2 objects included), and the nightly purge of the
// media deletion queue. Allowed, denied and cross-family cases. Synthetic
// data only.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;

const as = (actor: Actor): AccessContext => ({ db, actor });
const withPin = (actor: Actor): Actor => (actor.kind === "parent" ? { ...actor, grownUpPinVerified: true } : actor);
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const backupJob: SystemActor = { kind: "system", job: "backup" };

// Family D: two children. Kid D1 has a book of their own (two pages, a
// drawing on each, a cover image the parent added), a page in a book shared
// with the parent, and an upload. Kid D2 has a page in the shared book too.
const famD = "fam-d";
const parentD = parent("parent-d", famD);
const kidD1 = "kid-d1";
const kidD2 = "kid-d2";
const soloBook = "book-d-solo";
const sharedBook = "book-d-shared";
const key = (n: number) => `media/00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const keys = {
  soloDrawing1: key(1),
  soloDrawing2: key(2),
  soloCover: key(3),
  sharedKid1Drawing: key(4),
  kid1Upload: key(5),
  sharedKid2Drawing: key(6),
  sharedParentDrawing: key(7),
};

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;
async function put(r2Key: string) {
  await bucket.put(r2Key, png, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
}

async function seedFamilyD() {
  await db.insert(family).values({ id: famD });
  await db.insert(parentUser).values({ id: parentD.parentUserId, familyId: famD, name: "Parent D", email: "parent-d@example.test" });
  await grant(db, famD, ["vpc"], parentD.parentUserId);
  await db.insert(childProfile).values([
    { id: kidD1, familyId: famD, nickname: "Kid D One", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" },
    { id: kidD2, familyId: famD, nickname: "Kid D Two", ageBand: "9-12", avatar: "avatar-owl", pinHash: "hash:synthetic" },
  ]);
  await db.insert(book).values([
    { id: soloBook, familyId: famD, title: "Synthetic solo book", mode: "kid" },
    { id: sharedBook, familyId: famD, title: "Synthetic shared book", mode: "co" },
  ]);
  await db.insert(contributor).values([
    { id: "c-solo-1", bookId: soloBook, childProfileId: kidD1, role: "writer" },
    { id: "c-solo-1i", bookId: soloBook, childProfileId: kidD1, role: "illustrator" },
    { id: "c-shared-1", bookId: sharedBook, childProfileId: kidD1, role: "writer" },
    { id: "c-shared-2", bookId: sharedBook, childProfileId: kidD2, role: "writer" },
    { id: "c-shared-p", bookId: sharedBook, parentUserId: parentD.parentUserId, role: "writer" },
  ]);
  const a = (id: string, r2Key: string, extra: Partial<typeof asset.$inferInsert>) => ({
    id,
    familyId: famD,
    kind: "drawing" as const,
    status: "ready" as const,
    r2Key,
    contentType: "image/png",
    byteSize: 8,
    ...extra,
  });
  await db.insert(asset).values([
    a("a-solo-1", keys.soloDrawing1, { bookId: soloBook, createdByChildProfileId: kidD1 }),
    a("a-solo-2", keys.soloDrawing2, { bookId: soloBook, createdByChildProfileId: kidD1 }),
    a("a-solo-cover", keys.soloCover, { bookId: soloBook, kind: "cover_image", createdByParentUserId: parentD.parentUserId }),
    // On the kid's page in the shared book, but uploaded by the parent: it goes with the page.
    a("a-shared-1", keys.sharedKid1Drawing, { bookId: sharedBook, createdByParentUserId: parentD.parentUserId }),
    a("a-upload-1", keys.kid1Upload, { bookId: sharedBook, kind: "upload", createdByChildProfileId: kidD1 }),
    a("a-shared-2", keys.sharedKid2Drawing, { bookId: sharedBook, createdByChildProfileId: kidD2 }),
    a("a-shared-p", keys.sharedParentDrawing, { bookId: sharedBook, createdByParentUserId: parentD.parentUserId }),
  ]);
  await db.insert(page).values([
    { id: "p-solo-0", bookId: soloBook, position: 0, text: "Synthetic", writerContributorId: "c-solo-1", drawingAssetId: "a-solo-1" },
    { id: "p-solo-1", bookId: soloBook, position: 1, text: "Synthetic", illustratorContributorId: "c-solo-1i", drawingAssetId: "a-solo-2" },
    { id: "p-shared-0", bookId: sharedBook, position: 0, text: "Synthetic", writerContributorId: "c-shared-1", drawingAssetId: "a-shared-1" },
    { id: "p-shared-1", bookId: sharedBook, position: 1, text: "Synthetic", writerContributorId: "c-shared-2", drawingAssetId: "a-shared-2" },
    { id: "p-shared-2", bookId: sharedBook, position: 2, text: "Synthetic", writerContributorId: "c-shared-p", drawingAssetId: "a-shared-p" },
  ]);
  // The AI-use log (SS-82): Kid D1's own call on their solo book, a parent's
  // call on Kid D1's page in the shared book, Kid D2's call on their page,
  // and a parent's call on the parent's own page.
  const use = (id: string, bookId: string, pageId: string, who: string | null, minute: number) => ({
    id,
    familyId: famD,
    bookId,
    pageId,
    actorType: who === null ? ("parent" as const) : ("child" as const),
    childProfileId: who,
    feature: "story_coach" as const,
    provider: "anthropic",
    model: "synthetic-model",
    occurredAt: new Date(Date.UTC(2026, 11, 14, 12, minute)),
  });
  await db.insert(aiUseLog).values([
    use("u-kid1-solo", soloBook, "p-solo-0", kidD1, 1),
    use("u-parent-on-kid1", sharedBook, "p-shared-0", null, 2),
    use("u-kid2", sharedBook, "p-shared-1", kidD2, 3),
    use("u-parent-own", sharedBook, "p-shared-2", null, 4),
    // Kid D2 uses a helper on Kid D1's page (contributing children may change each other's pages).
    use("u-kid2-on-kid1", sharedBook, "p-shared-0", kidD2, 5),
  ]);
  for (const k of Object.values(keys)) await put(k);
}

// Family E: VPC withdrawn. The parent can still review and delete.
const famE = "fam-e";
const parentE = parent("parent-e", famE);
const kidE = "kid-e";

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
  await seedFamilyD();
  await db.insert(family).values({ id: famE });
  await db.insert(parentUser).values({ id: parentE.parentUserId, familyId: famE, name: "Parent E", email: "parent-e@example.test" });
  await grant(db, famE, ["vpc"], parentE.parentUserId);
  await db.insert(childProfile).values({ id: kidE, familyId: famE, nickname: "Kid E", ageBand: "5-8", avatar: "avatar-cat", pinHash: "hash:synthetic" });
  await revoke(db, famE, "vpc", parentE.parentUserId);
});

afterAll(async () => {
  await dispose();
});

describe("getChildDataOverview", () => {
  it("allowed: the parent, without the grown-up PIN, sees each child's profile, books and files", async () => {
    const overview = await getChildDataOverview(as(parentD), famD);
    expect(overview.children.map((c) => c.profile.id)).toEqual([kidD1, kidD2]);
    const kid1 = overview.children[0]!;
    expect(kid1.profile).toEqual({ id: kidD1, familyId: famD, nickname: "Kid D One", ageBand: "5-8", avatar: "avatar-fox", aiLevel: "off" });
    expect(kid1.profile).not.toHaveProperty("pinHash");
    const books = Object.fromEntries(kid1.books.map((b) => [b.id, b]));
    expect(books[soloBook]).toMatchObject({ pagesByChild: 2, onlyThisChild: true });
    expect(books[sharedBook]).toMatchObject({ pagesByChild: 1, onlyThisChild: false });
    expect(kid1.uploads.map((u) => u.id).sort()).toEqual(["a-solo-1", "a-solo-2", "a-upload-1"]);
    // The AI-use log (SS-82): the child's own calls and calls on their pages, newest first; never another child's or the parent's own.
    expect(kid1.aiUse).toEqual({
      built: true,
      entries: [
        { bookId: sharedBook, pageId: "p-shared-0", feature: "story_coach", provider: "anthropic", model: "synthetic-model", madeBy: "another_child", occurredAt: new Date(Date.UTC(2026, 11, 14, 12, 5)) },
        { bookId: sharedBook, pageId: "p-shared-0", feature: "story_coach", provider: "anthropic", model: "synthetic-model", madeBy: "grown_up", occurredAt: new Date(Date.UTC(2026, 11, 14, 12, 2)) },
        { bookId: soloBook, pageId: "p-solo-0", feature: "story_coach", provider: "anthropic", model: "synthetic-model", madeBy: "child", occurredAt: new Date(Date.UTC(2026, 11, 14, 12, 1)) },
      ],
    });
    // Kid D2 sees their own two calls, both as theirs; no sibling ID in either child's entries.
    expect(overview.children[1]!.aiUse.entries.map((e) => [e.pageId, e.madeBy])).toEqual([
      ["p-shared-0", "child"],
      ["p-shared-1", "child"],
    ]);
    expect(JSON.stringify(kid1.aiUse)).not.toContain(kidD2);
    expect(overview.children[1]!.books.map((b) => b.id)).toEqual([sharedBook]);
    // Share links (SS-103): the ones to each child's own books, never the hash.
    const at = new Date(Date.UTC(2026, 11, 20));
    const ends = new Date(Date.UTC(2026, 11, 27));
    await db.insert(shareLink).values([
      { id: "link-solo", familyId: famD, bookId: soloBook, tokenHash: "synthetic-hash-solo", contentRevision: 0, createdAt: at, expiresAt: ends, revokedAt: null },
      { id: "link-shared", familyId: famD, bookId: sharedBook, tokenHash: "synthetic-hash-shared", contentRevision: 0, createdAt: new Date(at.getTime() - 1), expiresAt: ends, revokedAt: at },
    ]);
    // When a link was opened (SS-105): in the download, each link with its own views only.
    await db.insert(shareLinkView).values([
      { shareLinkId: "link-solo", viewedAt: at, device: "phone", browser: "safari", views: 2 },
      { shareLinkId: "link-solo", viewedAt: ends, device: "automated", browser: "other", views: 1 },
      { shareLinkId: "link-shared", viewedAt: at, device: "desktop", browser: "firefox", views: 1 },
    ]);
    const { children } = await getChildDataOverview(as(parentD), famD);
    expect(children[0]!.shareLinks).toEqual([
      { id: "link-solo", bookId: soloBook, createdAt: at, expiresAt: ends, revokedAt: null },
      { id: "link-shared", bookId: sharedBook, createdAt: new Date(at.getTime() - 1), expiresAt: ends, revokedAt: at },
    ]);
    expect(children[1]!.shareLinks.map((l) => l.bookId)).toEqual([sharedBook]);
    const exported = await exportChildData(as({ ...parentD, grownUpPinVerified: true }), famD);
    expect(exported.children[0]!.shareLinks[0]).toEqual({
      bookId: soloBook,
      createdAt: at.toISOString(),
      expiresAt: ends.toISOString(),
      revokedAt: null,
      views: [
        { viewedAt: ends.toISOString(), device: "automated", browser: "other", views: 1 },
        { viewedAt: at.toISOString(), device: "phone", browser: "safari", views: 2 },
      ],
    });
    expect(exported.children[1]!.shareLinks).toMatchObject([{ bookId: sharedBook, views: [{ device: "desktop", browser: "firefox", views: 1 }] }]);
    expect(JSON.stringify(exported)).not.toContain("synthetic-hash");
  });

  it("allowed after consent is withdrawn: review stays open (COPPA §312.6)", async () => {
    const overview = await getChildDataOverview(as(parentE), famE);
    expect(overview.children.map((c) => c.profile.id)).toEqual([kidE]);
  });

  it("denied: a child of the family can't open the dashboard", async () => {
    await expect(getChildDataOverview(as(child(kidD1, famD, parentD.parentUserId)), famD)).rejects.toThrow(AccessDeniedError);
  });

  it("denied: staff and jobs", async () => {
    await expect(getChildDataOverview(as({ kind: "admin", staffId: "staff-1" }), famD)).rejects.toThrow(AccessDeniedError);
    await expect(getChildDataOverview(as(retentionJob), famD)).rejects.toThrow(AccessDeniedError);
  });

  it("cross-family: another family's parent (with PIN), an invited co-author and another family's child are refused", async () => {
    await expect(getChildDataOverview(as(withPin(actors.parentC)), famD)).rejects.toThrow(AccessDeniedError);
    await expect(getChildDataOverview(as(withPin(actors.coAuthorB)), ids.famA)).rejects.toThrow(AccessDeniedError);
    await expect(getChildDataOverview(as(actors.childB), ids.famA)).rejects.toThrow(AccessDeniedError);
  });
});

describe("deleteChildProfile", () => {
  it("denied: without the grown-up PIN nothing is deleted", async () => {
    await expect(deleteChildProfile(as(parentD), { bucket }, kidD1)).rejects.toMatchObject({ reason: "grown_up_pin_required" });
    expect(await db.select().from(childProfile).where(eq(childProfile.id, kidD1))).toHaveLength(1);
  });

  it("denied: a child can't delete a profile, their own included", async () => {
    await expect(deleteChildProfile(as(child(kidD1, famD, parentD.parentUserId)), { bucket }, kidD1)).rejects.toThrow(AccessDeniedError);
  });

  it("cross-family: another family's parent with the PIN is refused, and the refusal is audited", async () => {
    await expect(deleteChildProfile(as(withPin(actors.parentC)), { bucket }, kidD1)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(deleteChildProfile(as(withPin(actors.coAuthorB)), { bucket }, ids.childA)).rejects.toMatchObject({ reason: "outside_family" });
    expect(await db.select().from(childProfile).where(inArray(childProfile.id, [kidD1, ids.childA]))).toHaveLength(2);
    const denials = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "authz.denied"), eq(auditLog.resourceId, kidD1), eq(auditLog.actorId, "parent-c")));
    expect(denials).toHaveLength(1);
  });

  it("denied: a missing profile looks the same as someone else's", async () => {
    await expect(deleteChildProfile(as(withPin(parentD)), { bucket }, "no-such-child")).rejects.toMatchObject({ reason: "not_found" });
  });

  it("allowed: deletes the profile, their pages, their own book and every linked file, R2 objects included", async () => {
    const result = await deleteChildProfile(as(withPin(parentD)), { bucket }, kidD1);
    expect(result).toEqual({ pages: 3, books: 1, files: 5, filesPending: 0 });

    expect(await db.select().from(childProfile).where(eq(childProfile.id, kidD1))).toHaveLength(0);
    expect(await db.select().from(book).where(eq(book.id, soloBook))).toHaveLength(0);
    expect((await db.select({ id: page.id }).from(page).where(eq(page.bookId, sharedBook))).map((p) => p.id).sort()).toEqual([
      "p-shared-1",
      "p-shared-2",
    ]);
    expect(await db.select().from(contributor).where(eq(contributor.childProfileId, kidD1))).toHaveLength(0);
    const left = (await db.select({ id: asset.id }).from(asset).where(eq(asset.familyId, famD))).map((r) => r.id).sort();
    expect(left).toEqual(["a-shared-2", "a-shared-p"]);

    for (const gone of [keys.soloDrawing1, keys.soloDrawing2, keys.soloCover, keys.sharedKid1Drawing, keys.kid1Upload]) {
      expect(await bucket.get(gone), gone).toBeNull();
    }
    for (const kept of [keys.sharedKid2Drawing, keys.sharedParentDrawing]) {
      expect(await bucket.get(kept), kept).not.toBeNull();
    }
    expect(await db.select().from(mediaDeletion)).toHaveLength(0);
    // The AI-use log of the deleted pages and book goes with them (SS-82); the sibling's and the parent's own stay.
    expect((await db.select({ id: aiUseLog.id }).from(aiUseLog).where(eq(aiUseLog.familyId, famD))).map((r) => r.id).sort()).toEqual([
      "u-kid2",
      "u-parent-own",
    ]);

    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.action, "child_profile.deleted"), eq(auditLog.resourceId, kidD1)));
    expect(audit).toMatchObject({ familyId: famD, actorType: "parent", actorId: parentD.parentUserId, metadata: { pages: 3, books: 1, files: 5 } });
    // IDs and counts only: no nickname or other child content.
    expect(JSON.stringify(audit)).not.toContain("Kid D One");
  });

  it("leaves the sibling and other families untouched", async () => {
    const overview = await getChildDataOverview(as(parentD), famD);
    expect(overview.children.map((c) => c.profile.id)).toEqual([kidD2]);
    expect(overview.children[0]!.books[0]).toMatchObject({ id: sharedBook, pagesByChild: 1 });
    expect(await db.select().from(childProfile).where(eq(childProfile.id, ids.childA))).toHaveLength(1);
  });

  it("deleting again is refused as not found", async () => {
    await expect(deleteChildProfile(as(withPin(parentD)), { bucket }, kidD1)).rejects.toMatchObject({ reason: "not_found" });
  });

  it("allowed after consent is withdrawn: a parent can always delete", async () => {
    const result = await deleteChildProfile(as(withPin(parentE)), { bucket }, kidE);
    expect(result).toEqual({ pages: 0, books: 0, files: 0, filesPending: 0 });
    // The consent records stay (retention schedule: consent records are kept).
    expect(await db.select().from(consentRecord).where(eq(consentRecord.familyId, famE))).toHaveLength(2);
  });

  it("when R2 fails, the rows are still deleted and the objects stay queued for the nightly purge", async () => {
    const kid = "kid-d3";
    const k = key(8);
    await db.insert(childProfile).values({ id: kid, familyId: famD, nickname: "Kid D Three", ageBand: "5-8", avatar: "avatar-frog", pinHash: "hash:synthetic" });
    await db.insert(asset).values({ id: "a-d3", familyId: famD, kind: "drawing", status: "ready", r2Key: k, contentType: "image/png", createdByChildProfileId: kid });
    await put(k);
    const failing: MediaBucket = {
      get: (x) => bucket.get(x),
      put: (...args) => bucket.put(...args),
      delete: () => Promise.reject(new Error("synthetic R2 outage")),
    };
    const result = await deleteChildProfile(as(withPin(parentD)), { bucket: failing }, kid);
    expect(result).toEqual({ pages: 0, books: 0, files: 1, filesPending: 1 });
    expect(await db.select().from(asset).where(eq(asset.id, "a-d3"))).toHaveLength(0);
    expect((await db.select().from(mediaDeletion)).map((r) => r.r2Key)).toEqual([k]);
    expect(await bucket.get(k)).not.toBeNull();

    // The nightly retention job finishes it.
    expect(await purgeDeletedMedia(as(retentionJob), bucket)).toBe(1);
    expect(await bucket.get(k)).toBeNull();
    expect(await db.select().from(mediaDeletion)).toHaveLength(0);
  });
});

describe("purgeDeletedMedia", () => {
  it("allowed: the retention job; an empty queue deletes nothing", async () => {
    expect(await purgeDeletedMedia(as(retentionJob), bucket)).toBe(0);
  });

  it("fails loudly on an R2 error, keeping the keys queued", async () => {
    await db.insert(mediaDeletion).values({ r2Key: key(9), requestId: "req-synthetic" });
    const failing: MediaBucket = { get: (x) => bucket.get(x), put: (...a) => bucket.put(...a), delete: () => Promise.reject(new Error("synthetic")) };
    await expect(purgeDeletedMedia(as(retentionJob), failing)).rejects.toThrow("synthetic");
    expect(await db.select().from(mediaDeletion)).toHaveLength(1);
    expect(await purgeDeletedMedia(as(retentionJob), bucket)).toBe(1);
  });

  it("denied: the backup job, staff, parents (even with the PIN) and children", async () => {
    for (const actor of [backupJob, { kind: "admin", staffId: "staff-1" } as const, withPin(actors.parentA), actors.childA]) {
      await expect(purgeDeletedMedia(as(actor), bucket)).rejects.toThrow(AccessDeniedError);
    }
  });

  it("cross-family: the queue holds no family, so another family's parent is refused like everyone else", async () => {
    await expect(purgeDeletedMedia(as(withPin(actors.parentC)), bucket)).rejects.toMatchObject({ reason: "system_only" });
  });
});
