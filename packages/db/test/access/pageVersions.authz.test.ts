import { daysToMs, retentionPeriods, type Actor, type SystemActor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  chooseAiVersion,
  deleteChildProfile,
  exportChildData,
  InvalidInputError,
  keepPageVersion,
  listPageVersions,
  purgePageVersions,
  restorePageVersion,
  setBookContributor,
  setPageDrawing,
  updatePageLayout,
  updatePageText,
  type AccessContext,
  type Database,
  type MediaBucket,
} from "../../src/access";
import { aiVersion, asset, auditLog, book, childProfile, contributor, family, mediaDeletion, moderationFlag, page, pageVersion } from "../../src/schema";
import { inArray } from "drizzle-orm";
import { localD1 } from "./d1";
import { actors, grant, ids, parent, seed } from "./seed";

// Page version history (SS-76), against a local D1 and R2: versions saved on
// meaningful edits and right before AI changes and restores, read with
// `page.read`, restored with the same actions as editing each part, and
// deleted by the `page-versions` retention rule (age and count) and with the
// child whose work they hold. Synthetic words and bytes only.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const minute = 60_000;

const versionsOf = (pageId: string) => db.select().from(pageVersion).where(eq(pageVersion.pageId, pageId)).orderBy(pageVersion.savedAt);
const pageRow = async (pageId: string) => (await db.select().from(page).where(eq(page.id, pageId)))[0]!;
const bookRow = async () => (await db.select().from(book).where(eq(book.id, ids.bookA)))[0]!;
/** Pretend the page's versions were saved `minutes` earlier than they were. */
async function age(pageId: string, minutes: number) {
  for (const v of await versionsOf(pageId)) {
    await db.update(pageVersion).set({ savedAt: new Date(v.savedAt.getTime() - minutes * minute) }).where(eq(pageVersion.id, v.id));
  }
}

async function drawing(id: string, opts: { createdByChild?: string } = {}) {
  const r2Key = `media/${crypto.randomUUID()}`;
  await db.insert(asset).values({ id, familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key, contentType: "image/png", createdByChildProfileId: opts.createdByChild ?? null });
  await bucket.put(r2Key, png.buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
  return r2Key;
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

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
  // Choosing an AI version needs the AI helpers consent (SS-86).
  await grant(db, ids.famA, ["ai_features"], ids.parentA);
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(pageVersion);
  await db.delete(aiVersion);
  await db.delete(moderationFlag);
  await db.update(page).set({ drawingAssetId: null, layout: "picture_top" });
  await db.update(page).set({ text: "Synthetic child text", writerContributorId: ids.contribChildA }).where(eq(page.id, ids.childPage));
  await db.update(page).set({ text: "Synthetic adult text", writerContributorId: ids.contribParentB }).where(eq(page.id, ids.coAuthorPage));
  await db.delete(asset);
  await db.delete(mediaDeletion);
  await db.update(family).set({ legalHold: false });
  await db.update(book).set({ status: "draft" });
});

describe("saving versions", () => {
  it("saves the page as it was on the first save of an editing session, not on every keystroke", async () => {
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic child text, more");
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic child text, more and more");
    const versions = await versionsOf(ids.childPage);
    expect(versions.map((v) => [v.reason, v.text, v.writerContributorId])).toEqual([["edit", "Synthetic child text", ids.contribChildA]]);
    expect(versions[0]!.familyId).toBe(ids.famA);

    // A later session saves the page as it was then.
    await age(ids.childPage, retentionPeriods.pageVersionEditMinutes + 1);
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic child text, the next day");
    expect((await versionsOf(ids.childPage)).map((v) => v.text)).toEqual(["Synthetic child text", "Synthetic child text, more and more"]);
  });

  it("saves the page whatever the time when a save removes most of its words", async () => {
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic child text that is quite long now");
    await updatePageText(as(actors.childA), ids.childPage, "");
    expect((await versionsOf(ids.childPage)).map((v) => v.text)).toEqual(["Synthetic child text", "Synthetic child text that is quite long now"]);
  });

  it("doesn't save an unchanged save, an empty page, or a copy of a version it already has", async () => {
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic child text");
    expect(await versionsOf(ids.childPage)).toHaveLength(0);
    await db.update(page).set({ text: "" }).where(eq(page.id, ids.childPage));
    await updatePageText(as(actors.childA), ids.childPage, "New words");
    expect(await versionsOf(ids.childPage)).toHaveLength(0);

    // Back to words a version already holds: that version's time moves, no copy.
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic child text");
    await age(ids.childPage, 60);
    await updatePageText(as(actors.childA), ids.childPage, "Different words");
    await age(ids.childPage, 60);
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic child text");
    await age(ids.childPage, 60);
    await updatePageText(as(actors.childA), ids.childPage, "Different words again");
    const versions = await versionsOf(ids.childPage);
    expect(versions.map((v) => v.text).sort()).toEqual(["Different words", "New words", "Synthetic child text"]);
  });

  it("saves a layout change and keeps the replaced drawing with its version", async () => {
    const oldKey = await drawing("d-old");
    await drawing("d-new");
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "d-old");
    await age(ids.childPage, 60);
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "d-new");
    const versions = await versionsOf(ids.childPage);
    expect(versions.at(-1)?.drawingAssetId).toBe("d-old");
    expect(await db.select().from(asset).where(eq(asset.id, "d-old"))).toHaveLength(1);
    expect(await bucket.get(oldKey)).not.toBeNull();

    await age(ids.childPage, 60);
    await updatePageLayout(as(actors.childA), ids.childPage, "full_bleed");
    expect((await versionsOf(ids.childPage)).at(-1)).toMatchObject({ layout: "picture_top", drawingAssetId: "d-new" });
  });

  it("still deletes a drawing replaced within the same session, which no version holds", async () => {
    const midKey = await drawing("d-mid");
    await drawing("d-1");
    await drawing("d-2");
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "d-1");
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "d-mid");
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "d-2");
    expect(await db.select().from(asset).where(eq(asset.id, "d-mid"))).toHaveLength(0);
    expect(await bucket.get(midKey)).toBeNull();
  });

  it("saves the page right before an AI version goes in the book, whatever the time", async () => {
    await drawing("orig");
    await drawing("ai-file");
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "orig");
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic words before the AI picture");
    const now = new Date();
    await db.insert(aiVersion).values({
      id: "v1",
      familyId: ids.famA,
      bookId: ids.bookA,
      pageId: ids.childPage,
      slot: "drawing",
      assetId: "ai-file",
      sourceAssetId: "orig",
      feature: "magic_polish",
      provider: "synthetic",
      model: "synthetic-image-model",
      generatedAt: now,
      idleSince: now,
    });
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: "v1" });
    const latest = (await versionsOf(ids.childPage)).at(-1);
    expect(latest).toMatchObject({ reason: "before_ai", text: "Synthetic words before the AI picture", drawingAssetId: "orig" });
  });
});

describe("keepPageVersion (SS-238)", () => {
  it("keeps the words a similar-length new version replaces, within the same editing session", async () => {
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic child text, more");
    await keepPageVersion(as(actors.childA), ids.childPage);
    await updatePageText(as(actors.childA), ids.childPage, "Another synthetic version.");
    const versions = await versionsOf(ids.childPage);
    expect(versions.map((v) => [v.reason, v.text])).toEqual([
      ["edit", "Synthetic child text"],
      ["before_ai", "Synthetic child text, more"],
    ]);
  });

  it("keeps nothing of an empty page, and no second copy", async () => {
    await keepPageVersion(as(actors.parentA), ids.childPage);
    await keepPageVersion(as(actors.parentA), ids.childPage);
    expect(await versionsOf(ids.childPage)).toHaveLength(1);
    await db.delete(pageVersion);
    await db.update(page).set({ text: "" }).where(eq(page.id, ids.childPage));
    await keepPageVersion(as(actors.parentA), ids.childPage);
    expect(await versionsOf(ids.childPage)).toHaveLength(0);
  });

  it("denies whoever may not change the page's words, another family, staff and a missing page", async () => {
    for (const actor of [actors.siblingA, actors.coAuthorB, actors.parentC, actors.childB, admin, retentionJob]) {
      await expectDenied(() => keepPageVersion(as(actor), ids.childPage));
    }
    await expectDenied(() => keepPageVersion(as(actors.parentA), "page-missing"), "not_found");
    expect(await versionsOf(ids.childPage)).toHaveLength(0);
  });
});

describe("listPageVersions", () => {
  beforeEach(async () => {
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic child text, changed");
  });

  it("shows the family's parent and the page's child every version, newest first, with what they may restore", async () => {
    for (const actor of [actors.childA, actors.parentA]) {
      const { versions } = await listPageVersions(as(actor), ids.childPage);
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({ reason: "edit", text: "Synthetic child text", drawingAssetId: null, canRestore: true });
    }
  });

  it("lets a reader who can't change the words see them but not restore them", async () => {
    const { versions } = await listPageVersions(as(actors.siblingA), ids.childPage);
    expect(versions[0]?.canRestore).toBe(false);
    const coAuthor = await listPageVersions(as(actors.coAuthorB), ids.childPage);
    expect(coAuthor.versions[0]?.canRestore).toBe(false);
  });

  it("denies another family, a family without consent, staff and a missing page", async () => {
    await expectDenied(() => listPageVersions(as(actors.parentC), ids.childPage));
    await expectDenied(() => listPageVersions(as(actors.childB), ids.childPage));
    await expectDenied(() => listPageVersions(as(actors.parentN), ids.childPage));
    await expectDenied(() => listPageVersions(as(admin), ids.childPage));
    await expectDenied(() => listPageVersions(as(actors.parentA), "no-such-page"), "not_found");
  });
});

describe("restorePageVersion", () => {
  async function editedVersion(): Promise<string> {
    await updatePageText(as(actors.childA), ids.childPage, "Oops, these words replaced everything");
    const [v] = await versionsOf(ids.childPage);
    return v!.id;
  }

  it("lets the page's child put the words back, saving the page first so it can be undone", async () => {
    const versionId = await editedVersion();
    const restored = await restorePageVersion(as(actors.childA), ids.childPage, versionId);
    expect(restored).toMatchObject({ pageId: ids.childPage, text: "Synthetic child text", textCheck: { personalInfo: false } });
    expect((await pageRow(ids.childPage)).text).toBe("Synthetic child text");
    const versions = await versionsOf(ids.childPage);
    expect(versions.at(-1)).toMatchObject({ reason: "before_restore", text: "Oops, these words replaced everything" });
    // ...and the undo is a restore too.
    await restorePageVersion(as(actors.parentA), ids.childPage, versions.at(-1)!.id);
    expect((await pageRow(ids.childPage)).text).toBe("Oops, these words replaced everything");
  });

  it("sends an approved book back to review and bumps its content revision (SS-96)", async () => {
    const versionId = await editedVersion();
    await db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));
    const before = (await bookRow()).contentRevision;
    await restorePageVersion(as(actors.parentA), ids.childPage, versionId);
    const after = await bookRow();
    expect(after.status).toBe("review");
    expect(after.contentRevision).toBeGreaterThan(before);
  });

  it("scans the restored words with the story-text filter (SS-106)", async () => {
    await updatePageText(as(actors.childA), ids.childPage, "Call me at 555-201-7788 any day");
    await age(ids.childPage, 60);
    await updatePageText(as(actors.childA), ids.childPage, "Clean synthetic words");
    const withPhone = (await versionsOf(ids.childPage)).find((v) => v.text.includes("555"))!;
    const restored = await restorePageVersion(as(actors.childA), ids.childPage, withPhone.id);
    expect(restored.textCheck.personalInfo).toBe(true);
    expect(await db.select().from(moderationFlag).where(eq(moderationFlag.pageId, ids.childPage))).not.toHaveLength(0);
  });

  it("puts the child's own drawing back and takes an AI picture out of the book", async () => {
    await drawing("orig");
    await drawing("ai-file");
    await drawing("later");
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "orig");
    await age(ids.childPage, 60);
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "later");
    const now = new Date();
    await db.insert(aiVersion).values({
      id: "v-later",
      familyId: ids.famA,
      bookId: ids.bookA,
      pageId: ids.childPage,
      slot: "drawing",
      assetId: "ai-file",
      sourceAssetId: "later",
      feature: "magic_polish",
      provider: "synthetic",
      model: "synthetic-image-model",
      generatedAt: now,
      idleSince: now,
      chosenAt: now,
    });
    const withOrig = (await versionsOf(ids.childPage)).find((v) => v.drawingAssetId === "orig")!;
    await restorePageVersion(as(actors.childA), ids.childPage, withOrig.id);
    expect((await pageRow(ids.childPage)).drawingAssetId).toBe("orig");
    expect((await db.select().from(aiVersion).where(eq(aiVersion.id, "v-later")))[0]?.chosenAt).toBeNull();
    // "later" is kept: the restore saved it.
    expect((await versionsOf(ids.childPage)).at(-1)).toMatchObject({ reason: "before_restore", drawingAssetId: "later" });
  });

  it("restoring the version saved before an AI change puts the child's drawing back in the book", async () => {
    await drawing("orig");
    await drawing("ai-file");
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "orig");
    const now = new Date();
    await db.insert(aiVersion).values({ id: "v1", familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, slot: "drawing", assetId: "ai-file", sourceAssetId: "orig", feature: "magic_polish", provider: "synthetic", model: "synthetic-image-model", generatedAt: now, idleSince: now });
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: "v1" });
    const beforeAi = (await versionsOf(ids.childPage)).find((v) => v.reason === "before_ai")!;
    const listed = await listPageVersions(as(actors.childA), ids.childPage);
    expect(listed.versions.find((v) => v.id === beforeAi.id)?.canRestore).toBe(true);
    await restorePageVersion(as(actors.childA), ids.childPage, beforeAi.id);
    expect((await db.select().from(aiVersion).where(eq(aiVersion.id, "v1")))[0]?.chosenAt).toBeNull();
  });

  it("denies someone who may read the page but not change the part that differs", async () => {
    const versionId = await editedVersion();
    // A child not on the book, and a co-author on a child's page (SS-87).
    await expectDenied(() => restorePageVersion(as(actors.siblingA), ids.childPage, versionId), "not_a_contributor");
    await expectDenied(() => restorePageVersion(as(actors.coAuthorB), ids.childPage, versionId));
    expect((await pageRow(ids.childPage)).text).toBe("Oops, these words replaced everything");
  });

  it("denies another family, a family without consent, staff and a missing page", async () => {
    const versionId = await editedVersion();
    await expectDenied(() => restorePageVersion(as(actors.parentC), ids.childPage, versionId));
    await expectDenied(() => restorePageVersion(as(actors.parentN), ids.childPage, versionId));
    await expectDenied(() => restorePageVersion(as(admin), ids.childPage, versionId));
    await expectDenied(() => restorePageVersion(as(actors.parentA), "no-such-page", versionId), "not_found");
    expect(await versionsOf(ids.childPage)).toHaveLength(1);
  });

  it("refuses a version of another page, an unknown one, and one the page already matches", async () => {
    const versionId = await editedVersion();
    await expect(restorePageVersion(as(actors.parentA), ids.coAuthorPage, versionId)).rejects.toBeInstanceOf(InvalidInputError);
    await expect(restorePageVersion(as(actors.parentA), ids.childPage, "no-such-version")).rejects.toBeInstanceOf(InvalidInputError);
    await restorePageVersion(as(actors.parentA), ids.childPage, versionId);
    await expect(restorePageVersion(as(actors.parentA), ids.childPage, versionId)).rejects.toMatchObject({ field: "nothing_to_restore" });
  });
});

describe("purgePageVersions (retention)", () => {
  const day = daysToMs(1);

  it("deletes versions past their age, with the drawings only they hold, and keeps the rest", async () => {
    const oldKey = await drawing("d-old");
    await drawing("d-new");
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "d-old");
    await age(ids.childPage, 60);
    await setPageDrawing(as(actors.childA), bucket, ids.childPage, "d-new");
    await age(ids.childPage, 60);
    await updatePageText(as(actors.childA), ids.childPage, "Recent synthetic words");
    const all = await versionsOf(ids.childPage);
    expect(all).toHaveLength(3);
    // The first two are old enough; the last was just saved.
    const now = Date.now() + daysToMs(retentionPeriods.pageVersionDays) - 30 * minute;
    expect(await purgePageVersions({ db, actor: retentionJob }, bucket, now)).toEqual({ deleted: 2, held: 0, filesPending: 0 });
    expect((await versionsOf(ids.childPage)).map((v) => v.text)).toEqual(["Synthetic child text"]);
    expect(await db.select().from(asset).where(eq(asset.id, "d-old"))).toHaveLength(0);
    expect(await bucket.get(oldKey)).toBeNull();
    // The page's drawing stays, though the deleted version held it too.
    expect(await db.select().from(asset).where(eq(asset.id, "d-new"))).toHaveLength(1);
  });

  it("keeps only the most recent versions of each page", async () => {
    const extra = 3;
    for (let i = 0; i < retentionPeriods.pageVersionsPerPage + extra; i++) {
      await updatePageText(as(actors.childA), ids.childPage, `Synthetic words number ${i}`);
      await age(ids.childPage, retentionPeriods.pageVersionEditMinutes + 1);
    }
    expect(await versionsOf(ids.childPage)).toHaveLength(retentionPeriods.pageVersionsPerPage + extra);
    expect((await listPageVersions(as(actors.childA), ids.childPage)).versions).toHaveLength(retentionPeriods.pageVersionsPerPage);
    expect((await purgePageVersions({ db, actor: retentionJob }, bucket)).deleted).toBe(extra);
    const kept = await versionsOf(ids.childPage);
    expect(kept).toHaveLength(retentionPeriods.pageVersionsPerPage);
    expect(kept.some((v) => v.text === "Synthetic child text")).toBe(false);
    expect((await purgePageVersions({ db, actor: retentionJob }, bucket)).deleted).toBe(0);
  });

  it("skips and counts a family on legal hold", async () => {
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic words on hold");
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    const later = Date.now() + daysToMs(retentionPeriods.pageVersionDays) + day;
    expect(await purgePageVersions({ db, actor: retentionJob }, bucket, later)).toEqual({ deleted: 0, held: 1, filesPending: 0 });
    expect(await versionsOf(ids.childPage)).toHaveLength(1);
  });

  it("runs only as the retention job", async () => {
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic words");
    const later = Date.now() + daysToMs(retentionPeriods.pageVersionDays) + day;
    await expectDenied(() => purgePageVersions(as(actors.parentA), bucket, later));
    await expectDenied(() => purgePageVersions({ db, actor: { kind: "system", job: "backup" } }, bucket, later));
    expect(await versionsOf(ids.childPage)).toHaveLength(1);
  });
});

describe("the parent's download (SS-66)", () => {
  it("includes the earlier versions of the child's pages, credited to the child then", async () => {
    await updatePageText(as(actors.childA), ids.childPage, "Synthetic child text, changed");
    const data = await exportChildData(as(parent(ids.parentA, ids.famA, true)), ids.famA);
    const kid = data.children.find((c) => c.profile.id === ids.childA)!;
    const bookA = kid.books.find((b) => b.id === ids.bookA)!;
    expect(bookA.earlierVersions).toEqual([{ position: 0, layout: "picture_top", text: "Synthetic child text", hasDrawing: false, savedAt: expect.any(String) }]);
    // The co-author's page isn't the child's.
    const sibling = data.children.find((c) => c.profile.id === ids.siblingA);
    expect(sibling?.books.flatMap((b) => b.earlierVersions) ?? []).toEqual([]);
  });
});

describe("deleting a child (SS-66)", () => {
  it("deletes the versions holding their work, on any page, with their earlier drawings", async () => {
    await db.insert(childProfile).values({ id: "kid-v", familyId: ids.famA, nickname: "Kid V", ageBand: "9-12", avatar: "avatar-owl", pinHash: "hash:synthetic" });
    await db.insert(contributor).values({ id: "contrib-kid-v", bookId: ids.bookA, childProfileId: "kid-v", role: "illustrator" });
    // Kid V drew the parent's page once; that drawing now lives only in a version.
    const keyV = await drawing("d-kid-v", { createdByChild: "kid-v" });
    await db.update(page).set({ drawingAssetId: "d-kid-v", illustratorContributorId: "contrib-kid-v" }).where(eq(page.id, ids.coAuthorPage));
    await drawing("d-parent");
    await age(ids.coAuthorPage, 60);
    await setPageDrawing(as(actors.parentA), bucket, ids.coAuthorPage, "d-parent");
    expect((await versionsOf(ids.coAuthorPage)).at(-1)).toMatchObject({ drawingAssetId: "d-kid-v", illustratorContributorId: "contrib-kid-v" });
    // A version of words that holds no work of Kid V's stays.
    await db.update(page).set({ illustratorContributorId: null }).where(eq(page.id, ids.coAuthorPage));

    await deleteChildProfile(as(parent(ids.parentA, ids.famA, true)), { bucket }, "kid-v");
    expect((await versionsOf(ids.coAuthorPage)).filter((v) => v.illustratorContributorId === "contrib-kid-v" || v.drawingAssetId === "d-kid-v")).toHaveLength(0);
    expect(await db.select().from(asset).where(eq(asset.id, "d-kid-v"))).toHaveLength(0);
    expect(await bucket.get(keyV)).toBeNull();
    expect(await db.select().from(asset).where(eq(asset.id, "d-parent"))).toHaveLength(1);
  });
});

describe("versions that go with a person (code review, SS-76)", () => {
  const version = (id: string, pageId: string, opts: { writer?: string | null; illustrator?: string | null; drawing?: string | null }) =>
    db.insert(pageVersion).values({
      id,
      familyId: ids.famA,
      bookId: ids.bookA,
      pageId,
      reason: "edit",
      text: `Synthetic words of ${id}`,
      layout: "picture_top",
      drawingAssetId: opts.drawing ?? null,
      writerContributorId: opts.writer ?? null,
      illustratorContributorId: opts.illustrator ?? null,
      savedAt: new Date(),
    });
  const versionIds = async () => (await db.select({ id: pageVersion.id }).from(pageVersion)).map((v) => v.id).sort();
  const assetIds = async (wanted: string[]) => (await db.select({ id: asset.id }).from(asset).where(inArray(asset.id, wanted))).map((a) => a.id).sort();

  it("removing someone's roles deletes the versions credited to them, so deleting the child later can't miss them", async () => {
    await db.insert(childProfile).values({ id: "kid-r", familyId: ids.famA, nickname: "Kid R", ageBand: "5-8", avatar: "avatar-owl", pinHash: "hash:synthetic" });
    await db.insert(contributor).values({ id: "contrib-kid-r", bookId: ids.bookA, childProfileId: "kid-r", role: "writer" });
    // The page's credit was moved to someone else; only old versions still hold Kid R's words and the drawing with them.
    const keyR = await drawing("d-only-in-r");
    await drawing("d-shared");
    await version("v-r", ids.coAuthorPage, { writer: "contrib-kid-r", drawing: "d-only-in-r" });
    await version("v-r-shared", ids.coAuthorPage, { writer: "contrib-kid-r", drawing: "d-shared" });
    await version("v-other", ids.coAuthorPage, { writer: ids.contribParentB, drawing: "d-shared" });

    await setBookContributor(as(parent(ids.parentA, ids.famA)), ids.bookA, { kind: "child", childProfileId: "kid-r" }, []);
    expect(await versionIds()).toEqual(["v-other"]);
    // The drawing only Kid R's version held goes (queued for R2); the one another version holds stays.
    expect(await assetIds(["d-only-in-r", "d-shared"])).toEqual(["d-shared"]);
    expect((await db.select().from(mediaDeletion)).map((m) => m.r2Key)).toContain(keyR);
    await db.delete(childProfile).where(eq(childProfile.id, "kid-r"));
  });

  it("removing roles still credited on a page is refused, and deletes no version", async () => {
    await version("v-a", ids.childPage, { writer: ids.contribChildA });
    await expect(setBookContributor(as(parent(ids.parentA, ids.famA)), ids.bookA, { kind: "child", childProfileId: ids.childA }, [])).rejects.toBeInstanceOf(InvalidInputError);
    expect(await versionIds()).toEqual(["v-a"]);
  });

  it("deleting a child keeps a drawing another version still holds, and the versions not theirs", async () => {
    await db.insert(childProfile).values({ id: "kid-d", familyId: ids.famA, nickname: "Kid D", ageBand: "9-12", avatar: "avatar-cat", pinHash: "hash:synthetic" });
    await db.insert(contributor).values({ id: "contrib-kid-d", bookId: ids.bookA, childProfileId: "kid-d", role: "writer" });
    // A sibling's drawing on the parent's page; Kid D only wrote words in one version that holds it.
    await drawing("d-sibling");
    const keyOnly = await drawing("d-only-kid-version");
    await version("v-kid", ids.coAuthorPage, { writer: "contrib-kid-d", illustrator: "contrib-child-a-illustrator", drawing: "d-sibling" });
    await version("v-sibling", ids.coAuthorPage, { illustrator: "contrib-child-a-illustrator", drawing: "d-sibling" });
    await version("v-kid-only", ids.coAuthorPage, { writer: "contrib-kid-d", drawing: "d-only-kid-version" });

    await deleteChildProfile(as(parent(ids.parentA, ids.famA, true)), { bucket }, "kid-d");
    expect(await versionIds()).toEqual(["v-sibling"]);
    expect(await assetIds(["d-sibling", "d-only-kid-version"])).toEqual(["d-sibling"]);
    expect(await bucket.get(keyOnly)).toBeNull();
  });
});
