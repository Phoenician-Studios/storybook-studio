import { type Actor, type SystemActor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  createCharacterUpload,
  deleteCharacter,
  deleteChildProfile,
  DeletionOnHoldError,
  getChildDataOverview,
  getPageAbilities,
  InvalidInputError,
  listCharacters,
  maxCharacterBytes,
  maxCharactersPerFamily,
  purgeUnfinishedCharacters,
  readSignedMedia,
  writeSignedMedia,
  type AccessContext,
  type Database,
  type MediaBucket,
  type MediaContext,
} from "../../src/access";
import { asset, auditLog, book, character, family, mediaDeletion, page } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, ids, parent, seed } from "./seed";

// The character library (SS-75), against a local D1 and R2: saving a
// drawing (or part of one) as a character, listing the family's characters
// with signed URLs, removing one, the nightly clean-up of saves that never
// finished, and child deletion. Synthetic bytes only.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
let now = Date.UTC(2026, 11, 1);
const media = (): MediaContext => ({ bucket, signingSecret: secret, now: () => now });
const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const png = { contentType: "image/png", byteSize: pngBytes.byteLength };
const hour = 3_600_000;

const bookN = "book-n";
const pageN = "page-n";

function tokenOf(url: string): string {
  expect(url.startsWith("/media/")).toBe(true);
  return url.slice("/media/".length);
}

function bodyOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function expectDenied(run: () => Promise<unknown>, reason?: string) {
  const before = (await db.select({ id: auditLog.id }).from(auditLog)).length;
  const error = await run().then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AccessDeniedError);
  if (reason) expect((error as AccessDeniedError).reason).toBe(reason);
  expect((await db.select({ id: auditLog.id }).from(auditLog)).length).toBe(before + 1);
}

/** Save a character as `actor` from `pageId`, upload its bytes, and return its ID. */
async function saved(actor: Actor, pageId: string = ids.childPage): Promise<string> {
  const ticket = await createCharacterUpload(as(actor), media(), pageId, png);
  const stored = await writeSignedMedia(db, media(), tokenOf(ticket.url), { contentType: "image/png", contentLength: pngBytes.byteLength, body: bodyOf(pngBytes) });
  expect(stored.ok).toBe(true);
  return ticket.characterId;
}

async function characterRow(id: string) {
  return (await db.select().from(character).where(eq(character.id, id)))[0];
}

async function pictureOf(id: string) {
  const row = await characterRow(id);
  return row ? (await db.select().from(asset).where(eq(asset.id, row.assetId)))[0] : undefined;
}

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
  // A book and page in the family that never gave consent.
  await db.insert(book).values({ id: bookN, familyId: ids.famNoConsent, title: "Synthetic Book N", mode: "parent" });
  await db.insert(page).values({ id: pageN, bookId: bookN, position: 0 });
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  now = Date.UTC(2026, 11, 1);
  await db.delete(character);
  await db.delete(asset);
  await db.delete(mediaDeletion);
  await db.update(family).set({ legalHold: false });
  await db.update(page).set({ illustratorContributorId: null });
});

describe("createCharacterUpload (page.read and character.create)", () => {
  it("lets a family child save a character from a page; it shows once the picture has arrived", async () => {
    const ticket = await createCharacterUpload(as(actors.childA), media(), ids.childPage, png);
    expect(ticket.expiresAt.getTime() - now).toBeLessThanOrEqual(5 * 60_000);
    // Not listed until its bytes arrive.
    expect(await listCharacters(as(actors.parentA), media(), ids.bookA)).toEqual([]);
    const stored = await writeSignedMedia(db, media(), tokenOf(ticket.url), { contentType: "image/png", contentLength: 8, body: bodyOf(pngBytes) });
    expect(stored.ok).toBe(true);

    const row = await characterRow(ticket.characterId);
    expect(row).toMatchObject({ familyId: ids.famA, childProfileId: ids.childA });
    const picture = await pictureOf(ticket.characterId);
    // A family-level drawing: no book, so deleting a book never takes the library with it.
    expect(picture).toMatchObject({ familyId: ids.famA, bookId: null, kind: "drawing", status: "ready", contentType: "image/png", createdByChildProfileId: ids.childA });
    // The key is a prefix and a random UUID only.
    expect(picture!.r2Key).toMatch(/^media\/[0-9a-f-]{36}$/);
  });

  it("files a grown-up's save from a child's picture under that child", async () => {
    await db.update(page).set({ illustratorContributorId: "contrib-child-a-illustrator" }).where(eq(page.id, ids.childPage));
    const id = await saved(actors.parentA);
    expect(await characterRow(id)).toMatchObject({ childProfileId: ids.childA });
    expect(await pictureOf(id)).toMatchObject({ createdByParentUserId: ids.parentA, createdByChildProfileId: null });
  });

  it("files a grown-up's save from a page with no child's picture under no child", async () => {
    const id = await saved(actors.parentA);
    expect(await characterRow(id)).toMatchObject({ childProfileId: null });
  });

  it("refuses an invited co-author: the library is the family's", async () => {
    await expectDenied(() => createCharacterUpload(as(actors.coAuthorB), media(), ids.childPage, png), "outside_family");
    expect(await db.select().from(character)).toEqual([]);
  });

  it("refuses another family and a missing page alike", async () => {
    await expectDenied(() => createCharacterUpload(as(actors.parentC), media(), ids.childPage, png), "outside_family");
    await expectDenied(() => createCharacterUpload(as(actors.childB), media(), ids.childPage, png), "outside_family");
    await expectDenied(() => createCharacterUpload(as(actors.parentA), media(), "page-missing", png));
  });

  it("refuses before verifiable parental consent", async () => {
    await expectDenied(() => createCharacterUpload(as(actors.parentN), media(), pageN, png), "consent_required");
  });

  it("refuses staff and system actors", async () => {
    await expectDenied(() => createCharacterUpload(as({ kind: "admin", staffId: "staff-1" }), media(), ids.childPage, png));
    await expectDenied(() => createCharacterUpload(as(retentionJob), media(), ids.childPage, png), "system_not_allowed");
  });

  it("takes PNG only, within the size limit", async () => {
    await expect(createCharacterUpload(as(actors.childA), media(), ids.childPage, { contentType: "image/jpeg", byteSize: 8 })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(createCharacterUpload(as(actors.childA), media(), ids.childPage, { contentType: "image/svg+xml", byteSize: 8 })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(createCharacterUpload(as(actors.childA), media(), ids.childPage, { contentType: "image/png", byteSize: maxCharacterBytes + 1 })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(createCharacterUpload(as(actors.childA), media(), ids.childPage, { contentType: "image/png", byteSize: 0 })).rejects.toBeInstanceOf(InvalidInputError);
    expect(await db.select().from(character)).toEqual([]);
  });

  it("stops at the family's limit and writes nothing past it", async () => {
    const assets = Array.from({ length: maxCharactersPerFamily }, () => ({ id: crypto.randomUUID(), r2Key: `media/${crypto.randomUUID()}` }));
    for (const a of assets) {
      await db.insert(asset).values({ ...a, familyId: ids.famA, kind: "drawing", status: "ready", contentType: "image/png" });
      await db.insert(character).values({ id: crypto.randomUUID(), familyId: ids.famA, assetId: a.id });
    }
    await expect(createCharacterUpload(as(actors.childA), media(), ids.childPage, png)).rejects.toBeInstanceOf(InvalidInputError);
    expect(await db.select().from(asset)).toHaveLength(maxCharactersPerFamily);
    expect(await db.select().from(character)).toHaveLength(maxCharactersPerFamily);
  });
});

describe("listCharacters (book.read and character.list)", () => {
  it("shows the family's characters to its parents and children, with signed URLs that serve the picture", async () => {
    const mine = await saved(actors.childA);
    now += 1000;
    const grownUps = await saved(actors.parentA);

    const forChild = await listCharacters(as(actors.childA), media(), ids.bookA);
    expect(forChild.map((c) => [c.id, c.canRemove])).toEqual([
      [grownUps, false],
      [mine, true],
    ]);
    const forSibling = await listCharacters(as(actors.siblingA), media(), ids.bookA2).catch((e: unknown) => e);
    // The sibling isn't on book A2 either, but a family child reads every family book.
    expect(Array.isArray(forSibling) && forSibling.map((c) => [c.id, c.canRemove])).toEqual([
      [grownUps, false],
      [mine, false],
    ]);
    const forParent = await listCharacters(as(actors.parentA), media(), ids.bookA2);
    expect(forParent.map((c) => c.canRemove)).toEqual([true, true]);

    const served = await readSignedMedia(db, media(), tokenOf(forChild[1]!.imageUrl));
    expect(served.ok).toBe(true);
  });

  it("never shows the library to an invited co-author, another family or staff", async () => {
    await saved(actors.childA);
    await expectDenied(() => listCharacters(as(actors.coAuthorB), media(), ids.bookA), "outside_family");
    await expectDenied(() => listCharacters(as(actors.parentC), media(), ids.bookA), "outside_family");
    await expectDenied(() => listCharacters(as(actors.childB), media(), ids.bookA), "outside_family");
    await expectDenied(() => listCharacters(as({ kind: "admin", staffId: "staff-1" }), media(), ids.bookA));
    await expectDenied(() => listCharacters(as(actors.parentA), media(), "book-missing"));
  });

  it("refuses before verifiable parental consent", async () => {
    await expectDenied(() => listCharacters(as(actors.parentN), media(), bookN), "consent_required");
  });
});

describe("getPageAbilities: characters", () => {
  it("offers the library to the family, never to an invited co-author", async () => {
    expect((await getPageAbilities(as(actors.childA), ids.childPage)).characters).toBe(true);
    expect((await getPageAbilities(as(actors.parentA), ids.coAuthorPage)).characters).toBe(true);
    expect((await getPageAbilities(as(actors.coAuthorB), ids.coAuthorPage)).characters).toBe(false);
  });
});

describe("deleteCharacter (asset.delete on its picture)", () => {
  it("lets the child who saved it remove it, with its file in storage", async () => {
    const id = await saved(actors.childA);
    const key = (await pictureOf(id))!.r2Key;
    await deleteCharacter(as(actors.childA), bucket, id);
    expect(await characterRow(id)).toBeUndefined();
    expect(await db.select().from(asset)).toEqual([]);
    expect(await bucket.get(key)).toBeNull();
  });

  it("lets the family's parent remove any of the family's characters", async () => {
    const id = await saved(actors.childA);
    await deleteCharacter(as(actors.parentA), bucket, id);
    expect(await characterRow(id)).toBeUndefined();
  });

  it("refuses a sibling, a co-author and another family, and a missing character alike", async () => {
    const id = await saved(actors.childA);
    await expectDenied(() => deleteCharacter(as(actors.siblingA), bucket, id), "child_not_allowed");
    await expectDenied(() => deleteCharacter(as(actors.coAuthorB), bucket, id), "outside_family");
    await expectDenied(() => deleteCharacter(as(actors.parentC), bucket, id), "outside_family");
    await expectDenied(() => deleteCharacter(as(actors.parentA), bucket, "character-missing"));
    expect(await characterRow(id)).toBeDefined();
  });

  it("deletes nothing while the family is on legal hold", async () => {
    const id = await saved(actors.childA);
    const key = (await pictureOf(id))!.r2Key;
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    await expect(deleteCharacter(as(actors.parentA), bucket, id)).rejects.toBeInstanceOf(DeletionOnHoldError);
    expect(await characterRow(id)).toBeDefined();
    expect(await bucket.get(key)).not.toBeNull();
    expect(await db.select().from(mediaDeletion)).toEqual([]);
  });
});

describe("purgeUnfinishedCharacters (the nightly `characters` rule)", () => {
  it("deletes saves whose picture never arrived after a day, and keeps the rest", async () => {
    const stale = await createCharacterUpload(as(actors.childA), media(), ids.childPage, png);
    const finished = await saved(actors.childA);
    await db.update(asset).set({ createdAt: new Date(now - 25 * hour) });
    const fresh = await createCharacterUpload(as(actors.childA), media(), ids.childPage, png);

    const result = await purgeUnfinishedCharacters(as(retentionJob), bucket, now);
    expect(result).toMatchObject({ deleted: 1, held: 0 });
    expect(await characterRow(stale.characterId)).toBeUndefined();
    expect(await characterRow(finished)).toBeDefined();
    expect(await characterRow(fresh.characterId)).toBeDefined();
  });

  it("skips and counts a family on legal hold", async () => {
    const stale = await createCharacterUpload(as(actors.childA), media(), ids.childPage, png);
    await db.update(asset).set({ createdAt: new Date(now - 25 * hour) });
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    expect(await purgeUnfinishedCharacters(as(retentionJob), bucket, now)).toMatchObject({ deleted: 0, held: 1 });
    expect(await characterRow(stale.characterId)).toBeDefined();
  });

  it("is the retention job's only", async () => {
    const stale = await createCharacterUpload(as(actors.childA), media(), ids.childPage, png);
    await db.update(asset).set({ createdAt: new Date(now - 25 * hour) });
    await expectDenied(() => purgeUnfinishedCharacters(as(actors.parentA), bucket, now));
    await expectDenied(() => purgeUnfinishedCharacters(as({ kind: "system", job: "backup" }), bucket, now), "system_not_allowed");
    expect(await characterRow(stale.characterId)).toBeDefined();
  });
});

describe("the child's data", () => {
  it("lists a grown-up's save from the child's picture among the child's files", async () => {
    await db.update(page).set({ illustratorContributorId: "contrib-child-a-illustrator" }).where(eq(page.id, ids.childPage));
    const id = await saved(actors.parentA);
    const assetId = (await characterRow(id))!.assetId;
    const overview = await getChildDataOverview(as(actors.parentA), ids.famA);
    const childA = overview.children.find((c) => c.profile.id === ids.childA)!;
    expect(childA.uploads.map((u) => u.id)).toContain(assetId);
    const sibling = overview.children.find((c) => c.profile.id === ids.siblingA)!;
    expect(sibling.uploads.map((u) => u.id)).not.toContain(assetId);
  });

  it("deletes the characters a child saved or drew with the child, and keeps the grown-up's own", async () => {
    // A throwaway child of family A, so the shared seed keeps its children.
    const kid = "kid-character";
    const { childProfile, contributor } = await import("../../src/schema");
    await db.insert(childProfile).values({ id: kid, familyId: ids.famA, nickname: "Kid C", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" });
    await db.insert(contributor).values({ id: "contrib-kid-character", bookId: ids.bookA, childProfileId: kid, role: "illustrator" });
    const kidActor: Actor = { kind: "child", childProfileId: kid, familyId: ids.famA, parentUserId: ids.parentA };

    const byKid = await saved(kidActor);
    await db.update(page).set({ illustratorContributorId: "contrib-kid-character" }).where(eq(page.id, ids.childPage));
    const fromKidsPicture = await saved(actors.parentA);
    await db.update(page).set({ illustratorContributorId: null }).where(eq(page.id, ids.childPage));
    const grownUpsOwn = await saved(actors.parentA);
    const keys = [(await pictureOf(byKid))!.r2Key, (await pictureOf(fromKidsPicture))!.r2Key];

    await deleteChildProfile(as(parent(ids.parentA, ids.famA, true)), { bucket }, kid);
    expect(await characterRow(byKid)).toBeUndefined();
    expect(await characterRow(fromKidsPicture)).toBeUndefined();
    expect(await characterRow(grownUpsOwn)).toBeDefined();
    for (const key of keys) expect(await bucket.get(key)).toBeNull();
  });
});
