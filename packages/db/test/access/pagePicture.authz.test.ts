import type { Actor, SystemActor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  InvalidInputError,
  chooseAiVersion,
  deleteChildProfile,
  finishMagicPolishRun,
  getBookAiState,
  getBookCredits,
  getMagicPolishStatus,
  keepOriginalDrawing,
  listAiVersions,
  moderateMagicPolishVersion,
  pagePictureVersionsPerRequest,
  purgeIdleAiVersions,
  recordMagicPolishFlag,
  recordMagicPolishUse,
  requestMagicPolish,
  requestPagePicture,
  saveMagicPolishVersion,
  saveStoryPlan,
  startMagicPolishRun,
  type AccessContext,
  type AssetImageModerator,
  type Database,
  type MediaBucket,
} from "../../src/access";
import { aiUseLog, aiVersion, asset, book, childProfile, magicPolishRequest, moderationFlag, page, storyPlan } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, grant, ids, parent, revoke, seed } from "./seed";

// Page pictures (SS-237), against a local D1 and R2: who may ask for pictures
// of a page's words, what the AI job reads to make them, and what a book says
// about them once one is chosen. They share Magic Polish's requests and job;
// magicPolish.authz.test.ts covers what the two have in common. Synthetic
// data and bytes only; the moderator is a test double.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const job = () => as({ kind: "system", job: "ai" } satisfies SystemActor);
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const jpeg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const passes: AssetImageModerator = { enabledFor: async () => true, check: async () => ({ outcome: "passed" }) };
const drawing = "asset-pp-drawing";
const otherPage = "page-pp-other";

async function setDrawing(pageId: string, assetId: string | null) {
  if (assetId !== null) {
    const key = `media/${crypto.randomUUID()}`;
    await bucket.put(key, jpeg().buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
    await db.insert(asset).values({ id: assetId, familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", r2Key: key, contentType: "image/png", byteSize: 7 });
  }
  await db.update(page).set({ drawingAssetId: assetId }).where(eq(page.id, pageId));
}

async function start(pageId: string = ids.childPage, actor: Actor = actors.childA) {
  const { request } = await requestPagePicture(as(actor), { pageId });
  const run = await startMagicPolishRun(job(), bucket, request.requestId);
  return { requestId: request.requestId, run };
}

/** A stored picture that passed moderation, offered on the page. */
async function madePicture(pageId: string = ids.childPage) {
  const { requestId, run } = await start(pageId);
  if (run.kind !== "run") throw new Error(`not run: ${run.reason}`);
  const at = new Date();
  await recordMagicPolishUse(job(), { requestId, feature: "page_picture", provider: "openai", model: "synthetic-image-model", occurredAt: at });
  const saved = await saveMagicPolishVersion(job(), bucket, {
    requestId,
    runId: run.runId,
    provenance: { feature: "page_picture", provider: "openai", model: "synthetic-image-model", generatedAt: at },
    image: { bytes: jpeg().buffer, contentType: "image/jpeg" },
  });
  await db.update(asset).set({ moderationStatus: "passed" }).where(eq(asset.id, saved.assetId));
  await finishMagicPolishRun(job(), { requestId, runId: run.runId, status: "done" });
  const [version] = await db.select({ id: aiVersion.id }).from(aiVersion).where(eq(aiVersion.assetId, saved.assetId));
  return { versionId: version!.id, assetId: saved.assetId };
}

const choose = (versionId: string, pageId: string = ids.childPage) => chooseAiVersion(as(actors.childA), { pageId, slot: "drawing", versionId });

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
  await grant(db, ids.famA, ["ai_features"], ids.parentA);
  await grant(db, ids.famB, ["ai_features"], ids.parentB);
  await db.insert(page).values({ id: otherPage, bookId: ids.bookA, position: 2, text: "The synthetic dragon sails home.", writerContributorId: ids.contribChildA });
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(magicPolishRequest);
  await db.delete(aiVersion);
  await db.delete(aiUseLog);
  await db.delete(moderationFlag);
  await db.delete(storyPlan);
  await db.update(page).set({ drawingAssetId: null, illustratorContributorId: null }).where(eq(page.bookId, ids.bookA));
  await db.update(page).set({ text: "The synthetic dragon finds a lamp.", layout: "picture_top" }).where(eq(page.id, ids.childPage));
  await db.delete(asset).where(eq(asset.kind, "drawing"));
  await db.update(childProfile).set({ aiLevel: "full" }).where(eq(childProfile.familyId, ids.famA));
});

describe("requestPagePicture: allowed", () => {
  it("the child asks on a page with words and no drawing: one queued request, theirs", async () => {
    const { request, created } = await requestPagePicture(as(actors.childA), { pageId: ids.childPage });
    expect(created).toBe(true);
    const [row] = await db.select().from(magicPolishRequest).where(eq(magicPolishRequest.id, request.requestId));
    expect(row).toMatchObject({ feature: "page_picture", status: "queued", sourceAssetId: null, requestedByChildProfileId: ids.childA, requestedByParentUserId: null });
  });

  it("the family's parent may ask too, also on a page that has a drawing, which stays as it is", async () => {
    await setDrawing(ids.childPage, drawing);
    const { request } = await requestPagePicture(as(actors.parentA), { pageId: ids.childPage });
    const [row] = await db.select().from(magicPolishRequest).where(eq(magicPolishRequest.id, request.requestId));
    expect(row).toMatchObject({ sourceAssetId: drawing, requestedByParentUserId: ids.parentA });
    expect((await db.select({ d: page.drawingAssetId }).from(page).where(eq(page.id, ids.childPage)))[0]?.d).toBe(drawing);
  });

  it("asking again returns the open request; Magic Polish on the same page is its own request", async () => {
    await setDrawing(ids.childPage, drawing);
    const first = await requestPagePicture(as(actors.childA), { pageId: ids.childPage });
    expect(await requestPagePicture(as(actors.parentA), { pageId: ids.childPage })).toMatchObject({ created: false, request: { requestId: first.request.requestId } });
    const polish = await requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" });
    expect(polish.created).toBe(true);
    // Each panel sees only its own.
    expect(await getMagicPolishStatus(as(actors.childA), { pageId: ids.childPage, feature: "page_picture" })).toMatchObject({ requestId: first.request.requestId });
    expect(await getMagicPolishStatus(as(actors.childA), { pageId: ids.childPage })).toMatchObject({ requestId: polish.request.requestId });
  });
});

describe("requestPagePicture: denied", () => {
  it.each([
    ["a non-contributing sibling", actors.siblingA],
    ["a child of another family", actors.childB],
    ["a parent of another family", actors.parentC],
    ["staff", admin],
    ["the AI job", { kind: "system", job: "ai" } as Actor],
  ])("refuses %s and stores nothing", async (_who, actor) => {
    await expect(requestPagePicture(as(actor), { pageId: ids.childPage })).rejects.toBeInstanceOf(AccessDeniedError);
    expect(await db.select().from(magicPolishRequest)).toHaveLength(0);
  });

  it("refuses below AI level Full, for the parent on the child's page too", async () => {
    for (const aiLevel of ["off", "light"] as const) {
      await db.update(childProfile).set({ aiLevel }).where(eq(childProfile.id, ids.childA));
      for (const actor of [actors.childA, actors.parentA]) await expect(requestPagePicture(as(actor), { pageId: ids.childPage })).rejects.toEqual(new InvalidInputError("aiLevel"));
    }
  });

  it("refuses without the family's ai_features consent", async () => {
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    try {
      await expect(requestPagePicture(as(actors.childA), { pageId: ids.childPage })).rejects.toBeInstanceOf(AccessDeniedError);
    } finally {
      await grant(db, ids.famA, ["ai_features"], ids.parentA);
    }
  });

  it("needs the author's own words, and a layout with a picture", async () => {
    await db.update(page).set({ text: " \n " }).where(eq(page.id, ids.childPage));
    await expect(requestPagePicture(as(actors.childA), { pageId: ids.childPage })).rejects.toEqual(new InvalidInputError("text"));
    await db.update(page).set({ text: "Words.", layout: "text_only" }).where(eq(page.id, ids.childPage));
    await expect(requestPagePicture(as(actors.childA), { pageId: ids.childPage })).rejects.toEqual(new InvalidInputError("layout"));
  });

  it("refuses a typed prompt", async () => {
    await expect(requestPagePicture(as(actors.childA), { pageId: ids.childPage, prompt: "a castle" } as never)).rejects.toBeInstanceOf(InvalidInputError);
  });
});

describe("the AI job's run", () => {
  it("reads the page's words, layout and plan from D1, for the child who asked", async () => {
    await saveStoryPlan(as(actors.childA), ids.bookA, { structure: "junior_spine", answers: { hero: { kind: "choice", choiceId: "dragon" }, place: { kind: "typed", text: "a lighthouse" } } });
    const { run } = await start();
    expect(run).toMatchObject({
      kind: "run",
      versionsWanted: pagePictureVersionsPerRequest,
      call: { familyId: ids.famA, pageId: ids.childPage, childProfileId: ids.childA },
      work: {
        feature: "page_picture",
        text: "The synthetic dragon finds a lamp.",
        layout: "picture_top",
        subject: { hero: { kind: "choice", choiceId: "dragon" }, place: { kind: "typed", text: "a lighthouse" }, storyTypes: [] },
        reference: null,
      },
    });
  });

  it("runs without a plan, or with one that can't be read", async () => {
    expect((await start()).run).toMatchObject({ kind: "run", work: { subject: null } });
    await db.delete(magicPolishRequest);
    await db.insert(storyPlan).values({ bookId: ids.bookA, structure: "junior_spine", answers: { hero: "not an answer" } });
    expect((await start()).run).toMatchObject({ kind: "run", work: { subject: null } });
  });

  it("brings the picture another page of the book shows, never one that isn't chosen or is hidden", async () => {
    const made = await madePicture(otherPage);
    const reference = async () => {
      await db.delete(magicPolishRequest);
      const { run } = await start();
      return run.kind === "run" && run.work.feature === "page_picture" ? run.work.reference : undefined;
    };
    expect(await reference()).toBeNull();
    await choose(made.versionId, otherPage);
    const found = await reference();
    expect(found?.contentType).toBe("image/jpeg");
    expect([...(found?.bytes ?? [])]).toEqual([...jpeg()]);
    // A words-only page keeps its picture but shows none.
    const [before] = await db.select({ layout: page.layout }).from(page).where(eq(page.id, otherPage));
    await db.update(page).set({ layout: "text_only" }).where(eq(page.id, otherPage));
    expect(await reference()).toBeNull();
    await db.update(page).set({ layout: before!.layout }).where(eq(page.id, otherPage));
    expect(await reference()).not.toBeNull();
    await db.update(asset).set({ moderationStatus: "blocked" }).where(eq(asset.id, made.assetId));
    expect(await reference()).toBeNull();
  });

  it("never brings a picture from another book", async () => {
    const made = await madePicture(otherPage);
    await choose(made.versionId, otherPage);
    await db.update(page).set({ bookId: ids.bookA2 }).where(eq(page.id, otherPage));
    try {
      expect((await start()).run).toMatchObject({ kind: "run", work: { reference: null } });
    } finally {
      await db.update(page).set({ bookId: ids.bookA }).where(eq(page.id, otherPage));
    }
  });

  it("gives up when the words were taken off the page, or a drawing arrived, since it was asked for", async () => {
    const asked = await requestPagePicture(as(actors.childA), { pageId: ids.childPage });
    await db.update(page).set({ text: "" }).where(eq(page.id, ids.childPage));
    expect(await startMagicPolishRun(job(), bucket, asked.request.requestId)).toEqual({ kind: "skip", reason: "no_words" });
    await db.update(page).set({ text: "Words again." }).where(eq(page.id, ids.childPage));
    const again = await requestPagePicture(as(actors.childA), { pageId: ids.childPage });
    await setDrawing(ids.childPage, drawing);
    expect(await startMagicPolishRun(job(), bucket, again.request.requestId)).toEqual({ kind: "skip", reason: "drawing_changed" });
  });

  it("logs, flags and stores only as the request's own feature, up to its own number of versions", async () => {
    const { requestId, run } = await start();
    if (run.kind !== "run") throw new Error("not run");
    const at = new Date();
    await expect(recordMagicPolishUse(job(), { requestId, feature: "magic_polish", provider: "openai", model: "m", occurredAt: at })).rejects.toEqual(new InvalidInputError("feature"));
    await recordMagicPolishUse(job(), { requestId, feature: "page_picture", provider: "openai", model: "m", occurredAt: at });
    const save = (feature: "magic_polish" | "page_picture") =>
      saveMagicPolishVersion(job(), bucket, { requestId, runId: run.runId, provenance: { feature, provider: "openai", model: "m", generatedAt: at }, image: { bytes: jpeg().buffer, contentType: "image/jpeg" } });
    await expect(save("magic_polish")).rejects.toBeInstanceOf(InvalidInputError);
    for (let i = 0; i < pagePictureVersionsPerRequest; i += 1) await save("page_picture");
    await expect(save("page_picture")).rejects.toBeInstanceOf(InvalidInputError);
    const stored = await db.select().from(aiVersion);
    expect(stored).toHaveLength(pagePictureVersionsPerRequest);
    expect(stored.every((v) => v.feature === "page_picture" && v.sourceAssetId === null && v.chosenAt === null)).toBe(true);
    await recordMagicPolishFlag(job(), { requestId, category: "violence", flaggedAt: at });
    expect(await db.select({ f: moderationFlag.aiFeature }).from(moderationFlag)).toEqual([{ f: "page_picture" }]);
  });

  it("offers a picture only once its stored file passed moderation", async () => {
    const { requestId, run } = await start();
    if (run.kind !== "run") throw new Error("not run");
    const at = new Date();
    await recordMagicPolishUse(job(), { requestId, feature: "page_picture", provider: "openai", model: "m", occurredAt: at });
    const { assetId } = await saveMagicPolishVersion(job(), bucket, {
      requestId,
      runId: run.runId,
      provenance: { feature: "page_picture", provider: "openai", model: "m", generatedAt: at },
      image: { bytes: jpeg().buffer, contentType: "image/jpeg" },
    });
    expect((await listAiVersions(as(actors.childA), { pageId: ids.childPage, slot: "drawing" })).versions).toHaveLength(0);
    await expect(moderateMagicPolishVersion(job(), bucket, passes, { requestId, assetId })).resolves.toEqual({ status: "passed" });
    expect((await listAiVersions(as(actors.childA), { pageId: ids.childPage, slot: "drawing" })).versions).toHaveLength(1);
  });
});

describe("in the book", () => {
  const credits = async () => (await getBookCredits(as(actors.parentA), ids.bookA)).line;

  it("is shown only once chosen, on a page with no drawing; the undo leaves the page without a picture", async () => {
    const { versionId } = await madePicture();
    expect((await listAiVersions(as(actors.childA), { pageId: ids.childPage, slot: "drawing" })).shown.kind).toBe("original");
    expect(await choose(versionId)).toMatchObject({ originalAssetId: null, shown: { kind: "ai_version", version: { id: versionId, sourceAssetId: null } } });
    expect((await keepOriginalDrawing(as(actors.childA), { pageId: ids.childPage, slot: "drawing" })).shown.kind).toBe("original");
  });

  it("can't be chosen by another family", async () => {
    const { versionId } = await madePicture();
    await expect(chooseAiVersion(as(actors.parentC), { pageId: ids.childPage, slot: "drawing", versionId })).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(chooseAiVersion(as(actors.childB), { pageId: ids.childPage, slot: "drawing", versionId })).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("a drawing by the author takes the page back", async () => {
    const { versionId } = await madePicture();
    await choose(versionId);
    await setDrawing(ids.childPage, drawing);
    const now = await listAiVersions(as(actors.childA), { pageId: ids.childPage, slot: "drawing" });
    expect(now).toMatchObject({ versions: [], shown: { kind: "original" } });
    await expect(choose(versionId)).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("credits the picture to an AI helper while it is shown, and the person who drew only for their own drawing", async () => {
    await setDrawing(ids.childPage, drawing);
    await db.update(page).set({ illustratorContributorId: ids.contribChildA }).where(eq(page.id, ids.childPage));
    const before = await credits();
    expect(before).not.toContain("AI helper");
    const { versionId } = await madePicture();
    // Offered and logged, but not in the book: no credit.
    expect(await credits()).toBe(before);
    await choose(versionId);
    expect(await credits()).toMatch(/Pictures by an AI helper$/);
    expect(await getBookAiState(as(actors.parentA), ids.bookA)).toMatchObject({ aiMadePictures: true, polishedWithAiHelpers: false });
    // A words-only page keeps its picture but shows none, so nobody is credited for it but the author again.
    await db.update(page).set({ layout: "text_only" }).where(eq(page.id, ids.childPage));
    expect(await credits()).toBe(before);
    expect(await getBookAiState(as(actors.parentA), ids.bookA)).toMatchObject({ aiMadePictures: false, polishedWithAiHelpers: false });
    await db.update(page).set({ layout: "picture_top" }).where(eq(page.id, ids.childPage));
    expect(await credits()).toMatch(/Pictures by an AI helper$/);
    await keepOriginalDrawing(as(actors.childA), { pageId: ids.childPage, slot: "drawing" });
    expect(await credits()).toBe(before);
  });

  it("choosing one, or moderation hiding it, sends an approved book back to review (triggers of migration 0045)", async () => {
    const { versionId, assetId } = await madePicture();
    const approve = () => db.update(book).set({ status: "approved" }).where(eq(book.id, ids.bookA));
    const status = async () => (await db.select({ s: book.status }).from(book).where(eq(book.id, ids.bookA)))[0]?.s;
    try {
      await approve();
      await db.update(aiVersion).set({ chosenAt: new Date() }).where(eq(aiVersion.id, versionId));
      expect(await status()).toBe("review");
      await approve();
      await db.update(asset).set({ moderationNote: "fantasy_violence" }).where(eq(asset.id, assetId));
      expect(await status()).toBe("review");
      await approve();
      await db.update(asset).set({ moderationStatus: "blocked" }).where(eq(asset.id, assetId));
      expect(await status()).toBe("review");
    } finally {
      await db.update(book).set({ status: "draft" }).where(eq(book.id, ids.bookA));
    }
  });
});

describe("retention and deletion", () => {
  const day = 86_400_000;

  it("keeps a chosen picture on a page with no drawing, and deletes one nobody chose once its time is up", async () => {
    const kept = await madePicture();
    await choose(kept.versionId);
    const idle = await madePicture(otherPage);
    await db.update(aiVersion).set({ idleSince: new Date(Date.now() - 400 * day), createdAt: new Date(Date.now() - 400 * day) });
    await purgeIdleAiVersions(as(retentionJob), bucket);
    expect(await db.select({ id: aiVersion.id }).from(aiVersion)).toEqual([{ id: kept.versionId }]);
    expect(await db.select().from(asset).where(eq(asset.id, idle.assetId))).toHaveLength(0);
  });

  it("a new one isn't due just because it has no drawing behind it", async () => {
    const { versionId } = await madePicture();
    await purgeIdleAiVersions(as(retentionJob), bucket);
    expect(await db.select().from(aiVersion).where(eq(aiVersion.id, versionId))).toHaveLength(1);
  });

  // Last: it deletes the child the other tests use.
  it("goes with the child whose page it is on, file and all", async () => {
    const { versionId, assetId } = await madePicture();
    await choose(versionId);
    const [file] = await db.select({ key: asset.r2Key }).from(asset).where(eq(asset.id, assetId));
    await deleteChildProfile(as(parent(ids.parentA, ids.famA, true)), { bucket }, ids.childA);
    expect(await db.select().from(aiVersion).where(eq(aiVersion.id, versionId))).toHaveLength(0);
    expect(await db.select().from(asset).where(eq(asset.id, assetId))).toHaveLength(0);
    expect(await bucket.get(file!.key)).toBeNull();
  });
});
