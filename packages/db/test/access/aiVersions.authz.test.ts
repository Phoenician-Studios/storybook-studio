import type { Actor, SystemActor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  InvalidInputError,
  aiCreditFeatures,
  chooseAiVersion,
  deleteChildProfile,
  getBookAiState,
  keepOriginalDrawing,
  listAiVersions,
  purgeIdleAiVersions,
  recordAiUse,
  saveAiVersion,
  type AccessContext,
  type Database,
  type MediaBucket,
  type NewAiVersion,
} from "../../src/access";
import { aiUseLog, aiVersion, asset, book, childProfile, contributor, family, mediaDeletion, page, parentUser } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, parent, revoke, seed } from "./seed";

// AI versions of a page's picture (SS-86), against a local D1 and R2: the
// original is always kept and never pre-replaced, one-tap undo, labels'
// provenance, the per-book AI state that drives the "polished with AI
// helpers" credit, and the `ai_versions` retention row (nightly rule, and
// child deletion). Synthetic data and synthetic bytes only.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const day = 86_400_000;
const at = new Date(Date.UTC(2026, 11, 14, 12, 0, 0));
const original = "asset-original-a";
const otherOriginal = "asset-original-a-coauthor";
const syntheticPng = () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).buffer;

function polish(overrides: Partial<NewAiVersion> = {}): NewAiVersion {
  return {
    pageId: ids.childPage,
    slot: "drawing",
    sourceAssetId: original,
    provenance: { feature: "magic_polish", provider: "synthetic", model: "synthetic-image-model", generatedAt: at },
    image: { bytes: syntheticPng(), contentType: "image/png" },
    ...overrides,
  };
}

/** The AI client's log row for the call that made a version (it writes it before releasing the output). */
async function logCall(actor: Actor, pageId: string, generatedAt: Date = at, feature: "magic_polish" | "read_aloud" | "story_coach" | "word_helper" = "magic_polish") {
  await recordAiUse(as(actor), { pageId, feature, provider: "synthetic", model: "synthetic-image-model", occurredAt: generatedAt });
}

async function freshVersion(actor: Actor = actors.childA, generatedAt: Date = at) {
  await logCall(actor, ids.childPage, generatedAt);
  return saveAndModerate(as(actor), bucket, polish({ provenance: { feature: "magic_polish", provider: "synthetic", model: "synthetic-image-model", generatedAt } }));
}

const versionRows = () => db.select().from(aiVersion);

/**
 * Save a version, then let image moderation pass it (SS-107): a new version
 * is `held`, hidden until `moderateAsset` passes the stored image. The
 * moderation step itself is tested in imageModeration.authz.test.ts.
 */
async function saveAndModerate(...args: Parameters<typeof saveAiVersion>) {
  const v = await saveAiVersion(...args);
  await db.update(asset).set({ moderationStatus: "passed" }).where(eq(asset.id, v.assetId));
  return v;
}

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
  await grant(db, ids.famA, ["ai_features"], ids.parentA);
  await grant(db, ids.famB, ["ai_features"], ids.parentB);
  await db.insert(asset).values([
    { id: original, familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key: `media/${crypto.randomUUID()}`, contentType: "image/png" },
    { id: otherOriginal, familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key: `media/${crypto.randomUUID()}`, contentType: "image/png" },
    { id: "asset-upload-a", familyId: ids.famA, bookId: ids.bookA, kind: "upload", status: "ready", r2Key: `raw/${crypto.randomUUID()}`, contentType: "image/png" },
  ]);
  await db.update(page).set({ drawingAssetId: original }).where(eq(page.id, ids.childPage));
  await db.update(page).set({ drawingAssetId: otherOriginal }).where(eq(page.id, ids.coAuthorPage));
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  // A clean slate: every drawing (and so every AI version) goes, then the two originals come back.
  await db.delete(asset).where(eq(asset.kind, "drawing"));
  await db.insert(asset).values([
    { id: original, familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key: `media/${crypto.randomUUID()}`, contentType: "image/png" },
    { id: otherOriginal, familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key: `media/${crypto.randomUUID()}`, contentType: "image/png" },
  ]);
  await db.update(page).set({ drawingAssetId: original }).where(eq(page.id, ids.childPage));
  await db.update(page).set({ drawingAssetId: otherOriginal }).where(eq(page.id, ids.coAuthorPage));
  await db.delete(aiUseLog);
  await db.delete(mediaDeletion);
});

describe("saveAiVersion: allowed", () => {
  it("stores a logged Magic Polish output next to the original, never chosen, with its provenance and an R2 object", async () => {
    const v = await freshVersion();
    expect(v).toMatchObject({ pageId: ids.childPage, slot: "drawing", sourceAssetId: original, chosen: false });
    expect(v.provenance).toEqual({ feature: "magic_polish", provider: "synthetic", model: "synthetic-image-model", generatedAt: at });
    // The original is untouched and still what the page shows.
    const [p] = await db.select({ drawing: page.drawingAssetId }).from(page).where(eq(page.id, ids.childPage));
    expect(p?.drawing).toBe(original);
    const state = await listAiVersions(as(actors.childA), { pageId: ids.childPage, slot: "drawing" });
    expect(state.shown).toEqual({ kind: "original", assetId: original });
    expect(state.versions.map((x) => x.id)).toEqual([v.id]);
    // The AI image is a book file with a random key, in R2.
    const [file] = await db.select().from(asset).where(eq(asset.id, v.assetId));
    expect(file).toMatchObject({ familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", createdByChildProfileId: ids.childA });
    expect(file?.r2Key).toMatch(/^media\/[0-9a-f-]{36}$/);
    expect(await bucket.get(file!.r2Key)).not.toBeNull();
  });

  it("lets a parent helping on the page save one", async () => {
    const v = await freshVersion(actors.parentA);
    const [file] = await db.select().from(asset).where(eq(asset.id, v.assetId));
    expect(file).toMatchObject({ createdByParentUserId: ids.parentA, createdByChildProfileId: null });
  });
});

describe("saveAiVersion: image moderation (SS-107)", () => {
  it("a new version is held: not listed, not shown, not choosable, until moderation passes it", async () => {
    await logCall(actors.childA, ids.childPage);
    const v = await saveAiVersion(as(actors.childA), bucket, polish());
    const [file] = await db.select({ s: asset.moderationStatus }).from(asset).where(eq(asset.id, v.assetId));
    expect(file?.s).toBe("held");
    const state = await listAiVersions(as(actors.childA), { pageId: ids.childPage, slot: "drawing" });
    expect(state.versions.map((x) => x.id)).not.toContain(v.id);
    await expect(chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v.id })).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("a chosen version that is later blocked stops being the page's picture: the original shows again", async () => {
    const v = await freshVersion();
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v.id });
    await db.update(asset).set({ moderationStatus: "blocked" }).where(eq(asset.id, v.assetId));
    const state = await getBookAiState(as(actors.childA), ids.bookA);
    expect(state.pages.find((p) => p.pageId === ids.childPage)?.picture).toEqual({ kind: "original", assetId: original });
    await keepOriginalDrawing(as(actors.childA), { pageId: ids.childPage, slot: "drawing" });
  });
});

describe("saveAiVersion: denied and refused", () => {
  it("denies a non-contributing sibling, another family and staff, and stores nothing", async () => {
    await logCall(actors.childA, ids.childPage);
    await expect(saveAndModerate(as(actors.siblingA), bucket, polish())).rejects.toMatchObject({ reason: "not_a_contributor" });
    await expect(saveAndModerate(as(actors.childB), bucket, polish())).rejects.toMatchObject({ reason: "outside_family" });
    await expect(saveAndModerate(as(actors.parentC), bucket, polish())).rejects.toMatchObject({ reason: "outside_family" });
    await expect(saveAndModerate(as(admin), bucket, polish())).rejects.toMatchObject({ reason: "staff_not_allowed" });
    await expect(saveAndModerate(as(retentionJob), bucket, polish())).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(saveAndModerate(as(actors.childA), bucket, polish({ pageId: "no-such-page" }))).rejects.toMatchObject({ reason: "not_found" });
    expect(await versionRows()).toHaveLength(0);
  });

  it("denies without ai_features consent, and without VPC", async () => {
    await logCall(actors.childA, ids.childPage);
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    try {
      await expect(saveAndModerate(as(actors.childA), bucket, polish())).rejects.toMatchObject({ reason: "consent_required" });
    } finally {
      await grant(db, ids.famA, ["ai_features"], ids.parentA);
    }
    await revoke(db, ids.famA, "vpc", ids.parentA);
    try {
      await expect(saveAndModerate(as(actors.parentA), bucket, polish())).rejects.toMatchObject({ reason: "consent_required" });
    } finally {
      await grant(db, ids.famA, ["vpc"], ids.parentA);
    }
    expect(await versionRows()).toHaveLength(0);
  });

  it("refuses a version not made from the page's current original drawing (the child's own input comes first)", async () => {
    await logCall(actors.childA, ids.childPage);
    await expect(saveAndModerate(as(actors.childA), bucket, polish({ sourceAssetId: otherOriginal }))).rejects.toBeInstanceOf(InvalidInputError);
    await db.update(page).set({ drawingAssetId: "asset-upload-a" }).where(eq(page.id, ids.childPage));
    await expect(saveAndModerate(as(actors.childA), bucket, polish({ sourceAssetId: "asset-upload-a" }))).rejects.toBeInstanceOf(InvalidInputError);
    await db.update(page).set({ drawingAssetId: null }).where(eq(page.id, ids.childPage));
    await expect(saveAndModerate(as(actors.childA), bucket, polish())).rejects.toBeInstanceOf(InvalidInputError);
    expect(await versionRows()).toHaveLength(0);
  });

  it("refuses a version with no matching AI-use log row, so nothing unlogged reaches the book", async () => {
    await expect(saveAndModerate(as(actors.childA), bucket, polish())).rejects.toBeInstanceOf(InvalidInputError);
    await logCall(actors.childA, ids.childPage, new Date(at.getTime() + 1000));
    await expect(saveAndModerate(as(actors.childA), bucket, polish())).rejects.toBeInstanceOf(InvalidInputError);
    await logCall(actors.childA, ids.coAuthorPage);
    await expect(saveAndModerate(as(actors.childA), bucket, polish())).rejects.toBeInstanceOf(InvalidInputError);
    expect(await versionRows()).toHaveLength(0);
  });

  it("rejects malformed input: unknown slot or feature, bad type or size, extra fields", async () => {
    await logCall(actors.childA, ids.childPage);
    const bad: Partial<NewAiVersion>[] = [
      { slot: "text" as never },
      { provenance: { feature: "story_coach" as never, provider: "synthetic", model: "synthetic-image-model", generatedAt: at } },
      { provenance: { feature: "magic_polish", provider: "Bad Provider", model: "synthetic-image-model", generatedAt: at } },
      { provenance: { feature: "magic_polish", provider: "synthetic", model: "synthetic-image-model", generatedAt: new Date("nope") } },
      { image: { bytes: new ArrayBuffer(0), contentType: "image/png" } },
      { image: { bytes: syntheticPng(), contentType: "image/svg+xml" as never } },
    ];
    for (const b of bad) await expect(saveAndModerate(as(actors.childA), bucket, polish(b))).rejects.toBeInstanceOf(InvalidInputError);
    await expect(saveAndModerate(as(actors.childA), bucket, { ...polish(), chosen: true } as never)).rejects.toBeInstanceOf(InvalidInputError);
    expect(await versionRows()).toHaveLength(0);
  });
});

describe("listAiVersions", () => {
  it("is open to whoever may read the book: the child, a sibling on the family bookshelf, a parent", async () => {
    const v = await freshVersion();
    for (const actor of [actors.childA, actors.siblingA, actors.parentA]) {
      expect((await listAiVersions(as(actor), { pageId: ids.childPage, slot: "drawing" })).versions.map((x) => x.id)).toEqual([v.id]);
    }
  });

  it("denies other families and staff", async () => {
    await expect(listAiVersions(as(actors.childB), { pageId: ids.childPage, slot: "drawing" })).rejects.toMatchObject({ reason: "outside_family" });
    await expect(listAiVersions(as(actors.parentC), { pageId: ids.childPage, slot: "drawing" })).rejects.toMatchObject({ reason: "outside_family" });
    await expect(listAiVersions(as(admin), { pageId: ids.childPage, slot: "drawing" })).rejects.toMatchObject({ reason: "staff_not_allowed" });
    await expect(listAiVersions(as(actors.childA), { pageId: "", slot: "drawing" })).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("hides versions made from an older drawing: the page shows its current original", async () => {
    const v = await freshVersion();
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v.id });
    await db.update(page).set({ drawingAssetId: otherOriginal }).where(eq(page.id, ids.childPage));
    const state = await listAiVersions(as(actors.childA), { pageId: ids.childPage, slot: "drawing" });
    expect(state.versions).toEqual([]);
    expect(state.shown).toEqual({ kind: "original", assetId: otherOriginal });
  });
});

describe("chooseAiVersion and keepOriginalDrawing (one-tap undo)", () => {
  it("puts an AI version in the book, switches between versions, and undo brings the original back", async () => {
    const v1 = await freshVersion();
    const v2 = await freshVersion(actors.childA, new Date(at.getTime() + 1000));
    let state = await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v1.id });
    expect(state.shown).toMatchObject({ kind: "ai_version", assetId: v1.assetId });
    state = await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v2.id });
    expect(state.shown).toMatchObject({ kind: "ai_version", assetId: v2.assetId });
    expect(state.versions.filter((x) => x.chosen).map((x) => x.id)).toEqual([v2.id]);
    // Choosing again is harmless.
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v2.id });

    state = await keepOriginalDrawing(as(actors.childA), { pageId: ids.childPage, slot: "drawing" });
    expect(state.shown).toEqual({ kind: "original", assetId: original });
    expect(state.versions.map((x) => x.chosen)).toEqual([false, false]);
    // Undo keeps the versions, so the child can change their mind again.
    expect(state.versions).toHaveLength(2);
    // Undo with nothing chosen is harmless.
    expect((await keepOriginalDrawing(as(actors.childA), { pageId: ids.childPage, slot: "drawing" })).shown.kind).toBe("original");
  });

  it("undo works with the AI helpers turned off, but choosing doesn't", async () => {
    const v = await freshVersion();
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v.id });
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    try {
      await expect(chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v.id })).rejects.toMatchObject({ reason: "consent_required" });
      expect((await keepOriginalDrawing(as(actors.childA), { pageId: ids.childPage, slot: "drawing" })).shown.kind).toBe("original");
    } finally {
      await grant(db, ids.famA, ["ai_features"], ids.parentA);
    }
  });

  it("denies a sibling, other families and staff, and changes nothing", async () => {
    const v = await freshVersion();
    const choose = (actor: Actor) => chooseAiVersion(as(actor), { pageId: ids.childPage, slot: "drawing", versionId: v.id });
    const undo = (actor: Actor) => keepOriginalDrawing(as(actor), { pageId: ids.childPage, slot: "drawing" });
    await expect(choose(actors.siblingA)).rejects.toMatchObject({ reason: "not_a_contributor" });
    await expect(choose(actors.childB)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(choose(actors.parentC)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(choose(admin)).rejects.toMatchObject({ reason: "staff_not_allowed" });
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v.id });
    await expect(undo(actors.siblingA)).rejects.toMatchObject({ reason: "not_a_contributor" });
    await expect(undo(actors.childB)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(undo(actors.parentC)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(undo(retentionJob)).rejects.toBeInstanceOf(AccessDeniedError);
    expect((await listAiVersions(as(actors.childA), { pageId: ids.childPage, slot: "drawing" })).shown.kind).toBe("ai_version");
  });

  it("refuses a version of another page, a stale version and an unknown one, and leaves the current choice alone", async () => {
    const v = await freshVersion();
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v.id });
    const other = await (async () => {
      await logCall(actors.parentA, ids.coAuthorPage);
      return saveAndModerate(as(actors.parentA), bucket, polish({ pageId: ids.coAuthorPage, sourceAssetId: otherOriginal }));
    })();
    await expect(chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: other.id })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: "no-such-version" })).rejects.toBeInstanceOf(InvalidInputError);
    expect((await listAiVersions(as(actors.childA), { pageId: ids.childPage, slot: "drawing" })).shown).toMatchObject({ kind: "ai_version", assetId: v.assetId });

    const v2 = await freshVersion(actors.childA, new Date(at.getTime() + 1000));
    await db.update(page).set({ drawingAssetId: otherOriginal }).where(eq(page.id, ids.childPage));
    await expect(chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v2.id })).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe("getBookAiState: labels and the honest credit, from the AI-use log and the picture shown", () => {
  it("has no credit and shows originals when no helper was used", async () => {
    const state = await getBookAiState(as(actors.parentA), ids.bookA);
    expect(state.polishedWithAiHelpers).toBe(false);
    expect(state.pages.map((p) => [p.pageId, p.usedAiHelpers, p.picture.kind])).toEqual([
      [ids.childPage, false, "original"],
      [ids.coAuthorPage, false, "original"],
    ]);
  });

  it("the credited helpers are exactly Story Coach, the word helper, Magic Polish, parent writing help (SS-80), page ideas (SS-234), page drafts (SS-235), storylines (SS-239), story drafts (SS-238) and page pictures (SS-237)", () => {
    expect([...aiCreditFeatures].sort()).toEqual(["magic_polish", "page_draft", "page_ideas", "page_picture", "parent_writing_help", "story_coach", "story_draft", "storylines", "word_helper"]);
  });

  it("Story Coach, the word helper or parent writing help alone, from the log, turns the credit on", async () => {
    for (const feature of ["story_coach", "word_helper", "parent_writing_help", "page_ideas", "page_draft", "storylines", "story_draft"] as const) {
      await db.delete(aiUseLog);
      // Parent writing help (SS-80), page drafts (SS-235) and story drafts (SS-238) are logged only for a parent.
      await recordAiUse(as(feature === "parent_writing_help" || feature === "page_draft" || feature === "story_draft" ? actors.parentA : actors.childA), { pageId: ids.childPage, feature, provider: "synthetic", model: "synthetic-model", occurredAt: at });
      const state = await getBookAiState(as(actors.parentA), ids.bookA);
      expect(state.polishedWithAiHelpers, feature).toBe(true);
      expect(state.pages.find((p) => p.pageId === ids.childPage)?.usedAiHelpers, feature).toBe(true);
    }
  });

  it("read-aloud alone doesn't make the book 'polished with AI helpers'", async () => {
    await logCall(actors.childA, ids.childPage, at, "read_aloud");
    expect((await getBookAiState(as(actors.parentA), ids.bookA)).polishedWithAiHelpers).toBe(false);
  });

  it("a logged Magic Polish call alone doesn't turn the credit on: the child's drawing is still the picture (SS-172)", async () => {
    await freshVersion();
    const state = await getBookAiState(as(actors.parentA), ids.bookA);
    expect(state.pages[0]).toMatchObject({ pageId: ids.childPage, usedAiHelpers: false, picture: { kind: "original", assetId: original } });
    expect(state.polishedWithAiHelpers).toBe(false);
  });

  it("polish then choose the AI version gives the AI credit and label", async () => {
    const v = await freshVersion();
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v.id });
    const state = await getBookAiState(as(actors.childA), ids.bookA);
    expect(state.pages[0]).toMatchObject({ usedAiHelpers: true, picture: { kind: "ai_version", assetId: v.assetId } });
    expect(state.pages[1]?.usedAiHelpers).toBe(false);
    expect(state.polishedWithAiHelpers).toBe(true);
  });

  it("polish then 'Keep my drawing' returns the credit to the child, and the AI-use log keeps the call", async () => {
    const v = await freshVersion();
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v.id });
    await keepOriginalDrawing(as(actors.childA), { pageId: ids.childPage, slot: "drawing" });
    const state = await getBookAiState(as(actors.childA), ids.bookA);
    expect(state.pages[0]).toMatchObject({ usedAiHelpers: false, picture: { kind: "original", assetId: original } });
    expect(state.polishedWithAiHelpers).toBe(false);
    // Only the credit derivation changed: the call is still in the log, with its feature, page, model and time.
    const log = await db.select().from(aiUseLog).where(eq(aiUseLog.pageId, ids.childPage));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ feature: "magic_polish", bookId: ids.bookA, model: "synthetic-image-model", occurredAt: at });
  });

  it("switching back and forth follows the picture each time", async () => {
    const v1 = await freshVersion();
    const v2 = await freshVersion(actors.childA, new Date(at.getTime() + 1000));
    const credit = async () => (await getBookAiState(as(actors.childA), ids.bookA)).polishedWithAiHelpers;
    expect(await credit()).toBe(false);
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v1.id });
    expect(await credit()).toBe(true);
    await keepOriginalDrawing(as(actors.childA), { pageId: ids.childPage, slot: "drawing" });
    expect(await credit()).toBe(false);
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v2.id });
    expect(await credit()).toBe(true);
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v1.id });
    expect(await credit()).toBe(true);
    await keepOriginalDrawing(as(actors.childA), { pageId: ids.childPage, slot: "drawing" });
    expect(await credit()).toBe(false);
    expect(await db.select().from(aiUseLog).where(eq(aiUseLog.feature, "magic_polish"))).toHaveLength(2);
  });

  it("a chosen version made from an older drawing isn't shown, so it doesn't credit AI", async () => {
    const v = await freshVersion();
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v.id });
    await db.update(page).set({ drawingAssetId: otherOriginal }).where(eq(page.id, ids.childPage));
    const state = await getBookAiState(as(actors.childA), ids.bookA);
    expect(state.pages[0]).toMatchObject({ usedAiHelpers: false, picture: { kind: "original", assetId: otherOriginal } });
    expect(state.polishedWithAiHelpers).toBe(false);
  });

  it("mixed books: each page's credit is its own, and the book's is on when any page's is", async () => {
    // Story Coach on the co-author page; Magic Polish tried and kept-original on the child's page.
    await logCall(actors.childA, ids.coAuthorPage, at, "story_coach");
    const v = await freshVersion();
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v.id });
    await keepOriginalDrawing(as(actors.childA), { pageId: ids.childPage, slot: "drawing" });
    let state = await getBookAiState(as(actors.parentA), ids.bookA);
    expect(state.pages.map((p) => [p.pageId, p.usedAiHelpers, p.picture.kind])).toEqual([
      [ids.childPage, false, "original"],
      [ids.coAuthorPage, true, "original"],
    ]);
    expect(state.polishedWithAiHelpers).toBe(true);

    // Story Coach on the same page as a kept drawing still credits that page: only Magic Polish follows the picture.
    await db.delete(aiUseLog).where(eq(aiUseLog.pageId, ids.coAuthorPage));
    await logCall(actors.childA, ids.childPage, new Date(at.getTime() + 5000), "story_coach");
    state = await getBookAiState(as(actors.parentA), ids.bookA);
    expect(state.pages.map((p) => [p.pageId, p.usedAiHelpers])).toEqual([
      [ids.childPage, true],
      [ids.coAuthorPage, false],
    ]);
    expect(state.polishedWithAiHelpers).toBe(true);

    // Polish chosen on the child's page, nothing on the other: only the polished page is credited.
    await db.delete(aiUseLog).where(eq(aiUseLog.feature, "story_coach"));
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v.id });
    state = await getBookAiState(as(actors.parentA), ids.bookA);
    expect(state.pages.map((p) => [p.pageId, p.usedAiHelpers, p.picture.kind])).toEqual([
      [ids.childPage, true, "ai_version"],
      [ids.coAuthorPage, false, "original"],
    ]);
  });

  it("denies other families and malformed IDs", async () => {
    await expect(getBookAiState(as(actors.childB), ids.bookA)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(getBookAiState(as(actors.parentC), ids.bookA)).rejects.toMatchObject({ reason: "outside_family" });
    await expect(getBookAiState(as(actors.parentA), "")).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe("retention (row ai_versions): the nightly ai-versions rule", () => {
  const job = () => as(retentionJob);

  it("only the retention job may run it", async () => {
    await freshVersion();
    await db.delete(asset).where(eq(asset.id, original));
    await expect(purgeIdleAiVersions(as(actors.parentA), bucket)).rejects.toMatchObject({ reason: "system_only" });
    await expect(purgeIdleAiVersions(as(actors.childA), bucket)).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(purgeIdleAiVersions(as({ kind: "system", job: "backup" }), bucket)).rejects.toMatchObject({ reason: "system_not_allowed" });
    expect(await versionRows()).toHaveLength(1);
  });

  it("deletes versions not in the book for 30 days, file and R2 object included; keeps the chosen one and the original", async () => {
    const kept = await freshVersion();
    const idle = await freshVersion(actors.childA, new Date(at.getTime() + 1000));
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: kept.id });
    const [idleFile] = await db.select({ key: asset.r2Key }).from(asset).where(eq(asset.id, idle.assetId));
    const now = Date.now();

    expect(await purgeIdleAiVersions(job(), bucket, now + 29 * day)).toMatchObject({ deleted: 0 });
    expect(await purgeIdleAiVersions(job(), bucket, now + 31 * day)).toEqual({ deleted: 1, held: 0, filesPending: 0 });
    expect((await versionRows()).map((r) => r.id)).toEqual([kept.id]);
    expect(await bucket.get(idleFile!.key)).toBeNull();
    expect(await db.select().from(asset).where(eq(asset.id, original))).toHaveLength(1);
    // Running it again deletes nothing more.
    expect(await purgeIdleAiVersions(job(), bucket, now + 31 * day)).toMatchObject({ deleted: 0 });
  });

  it("the 30 days restart when a version is taken out of the book (undo)", async () => {
    const v = await freshVersion();
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v.id });
    await db.update(aiVersion).set({ idleSince: new Date(Date.now() - 60 * day) }).where(eq(aiVersion.id, v.id));
    await keepOriginalDrawing(as(actors.childA), { pageId: ids.childPage, slot: "drawing" });
    expect(await purgeIdleAiVersions(job(), bucket, Date.now() + 29 * day)).toMatchObject({ deleted: 0 });
    expect(await purgeIdleAiVersions(job(), bucket, Date.now() + 31 * day)).toMatchObject({ deleted: 1 });
  });

  it("deletes at once a version whose original or page is gone, even a chosen one, and leaves no file behind", async () => {
    const v = await freshVersion();
    await chooseAiVersion(as(actors.childA), { pageId: ids.childPage, slot: "drawing", versionId: v.id });
    await db.delete(asset).where(eq(asset.id, original));
    expect(await versionRows()).toHaveLength(1);
    expect(await purgeIdleAiVersions(job(), bucket)).toMatchObject({ deleted: 1 });
    expect(await versionRows()).toHaveLength(0);
    expect(await db.select().from(asset).where(eq(asset.id, v.assetId))).toHaveLength(0);
  });

  it("keeps a family on legal hold's versions, and counts them", async () => {
    await freshVersion();
    await db.update(family).set({ legalHold: true }).where(eq(family.id, ids.famA));
    try {
      expect(await purgeIdleAiVersions(job(), bucket, Date.now() + 31 * day)).toEqual({ deleted: 0, held: 1, filesPending: 0 });
    } finally {
      await db.update(family).set({ legalHold: false }).where(eq(family.id, ids.famA));
    }
    expect(await versionRows()).toHaveLength(1);
  });
});

describe("deletion paths: book and child deletion take the AI versions", () => {
  it("deleting a child's profile deletes the AI versions of their pages, files and R2 objects included", async () => {
    await db.insert(family).values({ id: "fam-v" });
    await db.insert(parentUser).values({ id: "parent-v", familyId: "fam-v", name: "Parent V", email: "parent-v@example.test" });
    await grant(db, "fam-v", ["vpc", "ai_features"], "parent-v");
    await db.insert(childProfile).values({ id: "kid-v", familyId: "fam-v", nickname: "Kid V", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" });
    await db.insert(book).values({ id: "book-v", familyId: "fam-v", title: "Synthetic Book V", mode: "co" });
    await db.insert(contributor).values({ id: "c-v", bookId: "book-v", childProfileId: "kid-v", role: "illustrator" });
    await db.insert(asset).values({ id: "orig-v", familyId: "fam-v", bookId: "book-v", kind: "drawing", status: "ready", r2Key: `media/${crypto.randomUUID()}`, contentType: "image/png" });
    await db.insert(page).values({ id: "p-v", bookId: "book-v", position: 0, text: "Synthetic", illustratorContributorId: "c-v", drawingAssetId: "orig-v" });
    const parentV = parent("parent-v", "fam-v");
    await recordAiUse(as(parentV), { pageId: "p-v", feature: "magic_polish", provider: "synthetic", model: "synthetic-image-model", occurredAt: at });
    const v = await saveAndModerate(as(parentV), bucket, polish({ pageId: "p-v", sourceAssetId: "orig-v" }));
    const [file] = await db.select({ key: asset.r2Key }).from(asset).where(eq(asset.id, v.assetId));

    const pin = parent("parent-v", "fam-v", true);
    await deleteChildProfile(as(pin), { bucket }, "kid-v");
    expect(await db.select().from(aiVersion).where(eq(aiVersion.familyId, "fam-v"))).toHaveLength(0);
    expect(await db.select().from(asset).where(eq(asset.id, v.assetId))).toHaveLength(0);
    expect(await bucket.get(file!.key)).toBeNull();
  });

  it("versions go with the book and with the family", async () => {
    const v = await freshVersion();
    await db.insert(book).values({ id: "book-w", familyId: ids.famA, title: "Synthetic Book W", mode: "kid" });
    await db.update(asset).set({ bookId: "book-w" }).where(eq(asset.id, v.assetId));
    await db.update(aiVersion).set({ bookId: "book-w" }).where(eq(aiVersion.id, v.id));
    await db.delete(book).where(eq(book.id, "book-w"));
    expect(await versionRows()).toHaveLength(0);
    expect(await db.select().from(asset).where(eq(asset.id, v.assetId))).toHaveLength(0);
  });
});
