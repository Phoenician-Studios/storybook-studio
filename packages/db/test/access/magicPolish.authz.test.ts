import type { Actor, SystemActor } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AccessDeniedError,
  InvalidInputError,
  abandonMagicPolishRequest,
  cancelMagicPolishRequest,
  consumeMagicPolishQuota,
  deleteChildProfile,
  finishMagicPolishRun,
  getMagicPolishStatus,
  listMagicPolishVersions,
  listAiVersions,
  magicPolishAbandonedAfterMs,
  magicPolishLeaseMs,
  magicPolishMaxAttempts,
  moderateMagicPolishVersion,
  purgeIdleAiVersions,
  readMagicPolishAiLevel,
  recordMagicPolishFlag,
  recordMagicPolishUse,
  releaseMagicPolishRun,
  requestMagicPolish,
  saveMagicPolishVersion,
  startMagicPolishRun,
  type AccessContext,
  type AssetImageModerator,
  type Database,
  type MediaBucket,
} from "../../src/access";
import { aiQuotaWindow, aiUseLog, aiVersion, asset, book, childProfile, contributor, family, magicPolishRequest, moderationFlag, page, parentUser } from "../../src/schema";
import { localD1 } from "./d1";
import { actors, child, grant, ids, parent, revoke, seed } from "./seed";

// Magic Polish requests (SS-83), against a local D1 and R2: who may ask, the
// AI job that runs them (the `ai` system actor, `magicPolish.run` only), and
// what each run step reads and writes for the requester. The original is
// never changed; versions are held until moderation passes them. Synthetic
// data and synthetic bytes only; the moderator is a test double.

let db: Database;
let bucket: MediaBucket;
let dispose: () => Promise<void>;
const as = (actor: Actor): AccessContext => ({ db, actor });
const aiJob: SystemActor = { kind: "system", job: "ai" };
const printJob: SystemActor = { kind: "system", job: "print" };
const retentionJob: SystemActor = { kind: "system", job: "retention" };
const admin: Actor = { kind: "admin", staffId: "staff-1" };
const jobCtx = () => as(aiJob);
const day = 86_400_000;
const original = "asset-mp-original";
const syntheticPng = () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);
const provenance = (generatedAt: Date) => ({ feature: "magic_polish" as const, provider: "openai", model: "synthetic-image-model", generatedAt });

function moderatorSaying(answer: Awaited<ReturnType<AssetImageModerator["check"]>>): AssetImageModerator {
  return { enabledFor: async () => true, check: async () => answer };
}

async function putOriginal(id: string, familyId: string = ids.famA, bookId: string = ids.bookA) {
  const key = `media/${crypto.randomUUID()}`;
  await bucket.put(key, syntheticPng().buffer, { httpMetadata: { contentType: "image/png" }, onlyIf: { etagDoesNotMatch: "*" } });
  await db.insert(asset).values({ id, familyId, bookId, kind: "drawing", status: "ready", r2Key: key, contentType: "image/png", byteSize: 11 });
}

/** The run token each started request was claimed with. */
const runs = new Map<string, string>();
const runOf = (requestId: string) => runs.get(requestId) ?? "no-run";

/** Ask as the child, then start the run as the AI job. */
async function startedRequest(actor: Actor = actors.childA) {
  const { request } = await requestMagicPolish(as(actor), { pageId: ids.childPage, style: "close" });
  const start = await startMagicPolishRun(jobCtx(), bucket, request.requestId);
  if (start.kind === "run") runs.set(request.requestId, start.runId);
  return { requestId: request.requestId, start };
}

/** The AI client's AI-use row for one call, then a stored version. */
async function savedVersion(requestId: string, generatedAt: Date = new Date()) {
  await recordMagicPolishUse(jobCtx(), { requestId, feature: "magic_polish", provider: "openai", model: "synthetic-image-model", occurredAt: generatedAt });
  return saveMagicPolishVersion(jobCtx(), bucket, { requestId, runId: runOf(requestId), provenance: provenance(generatedAt), image: { bytes: syntheticPng().buffer, contentType: "image/png" } });
}

beforeAll(async () => {
  ({ db, bucket, dispose } = await localD1());
  await seed(db);
  await grant(db, ids.famA, ["ai_features"], ids.parentA);
  await grant(db, ids.famB, ["ai_features"], ids.parentB);
});

afterAll(async () => {
  await dispose();
});

beforeEach(async () => {
  await db.delete(magicPolishRequest);
  await db.delete(aiUseLog);
  await db.delete(aiQuotaWindow);
  await db.delete(moderationFlag);
  await db.update(page).set({ drawingAssetId: null }).where(eq(page.id, ids.childPage));
  await db.delete(asset).where(eq(asset.kind, "drawing"));
  await putOriginal(original);
  await db.update(page).set({ drawingAssetId: original }).where(eq(page.id, ids.childPage));
  await db.update(childProfile).set({ aiLevel: "full" }).where(eq(childProfile.familyId, ids.famA));
});

describe("requestMagicPolish: allowed", () => {
  it("the child asks on their own page: one queued request for the page's current original, theirs", async () => {
    const { request, created } = await requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" });
    expect(created).toBe(true);
    expect(request).toMatchObject({ pageId: ids.childPage, style: "close", status: "queued", versionsSaved: 0 });
    const [row] = await db.select().from(magicPolishRequest).where(eq(magicPolishRequest.id, request.requestId));
    expect(row).toMatchObject({ familyId: ids.famA, bookId: ids.bookA, sourceAssetId: original, requestedByChildProfileId: ids.childA, requestedByParentUserId: null, attempts: 0 });
    // The original is untouched.
    const [p] = await db.select({ d: page.drawingAssetId }).from(page).where(eq(page.id, ids.childPage));
    expect(p?.d).toBe(original);
  });

  it("asking again while one is open returns it: one open request per page", async () => {
    const first = await requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" });
    const again = await requestMagicPolish(as(actors.parentA), { pageId: ids.childPage, style: "storybook" });
    expect(again.created).toBe(false);
    expect(again.request.requestId).toBe(first.request.requestId);
    expect(await db.select().from(magicPolishRequest)).toHaveLength(1);
  });

  it("the family's parent helping on the page may ask; the request is theirs", async () => {
    const { request } = await requestMagicPolish(as(actors.parentA), { pageId: ids.childPage, style: "balanced" });
    const [row] = await db.select().from(magicPolishRequest).where(eq(magicPolishRequest.id, request.requestId));
    expect(row).toMatchObject({ requestedByParentUserId: ids.parentA, requestedByChildProfileId: null, style: "balanced" });
  });
});

describe("requestMagicPolish: denied", () => {
  it.each([
    ["a non-contributing sibling", actors.siblingA],
    ["a child of another family", actors.childB],
    ["a parent of another family", actors.parentC],
    ["staff", admin],
    ["the AI job", aiJob],
  ])("refuses %s and stores nothing", async (_who, actor) => {
    await expect(requestMagicPolish(as(actor), { pageId: ids.childPage, style: "close" })).rejects.toBeInstanceOf(AccessDeniedError);
    expect(await db.select().from(magicPolishRequest)).toHaveLength(0);
  });

  it("refuses below AI level Full, on the server", async () => {
    await db.update(childProfile).set({ aiLevel: "light" }).where(eq(childProfile.id, ids.childA));
    await expect(requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" })).rejects.toBeInstanceOf(InvalidInputError);
    // A parent on the child's page is held to the child's level too.
    await expect(requestMagicPolish(as(actors.parentA), { pageId: ids.childPage, style: "close" })).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("refuses a page with no drawing, or a drawing that may not be shown", async () => {
    await db.update(asset).set({ moderationStatus: "blocked" }).where(eq(asset.id, original));
    await expect(requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" })).rejects.toBeInstanceOf(InvalidInputError);
    await db.update(page).set({ drawingAssetId: null }).where(eq(page.id, ids.childPage));
    await expect(requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" })).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("refuses an unknown style: there is no prompt to type", async () => {
    await expect(requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "a castle on fire" as never })).rejects.toBeInstanceOf(InvalidInputError);
  });

  it("refuses without the family's ai_features consent", async () => {
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    try {
      await expect(requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" })).rejects.toBeInstanceOf(AccessDeniedError);
    } finally {
      await grant(db, ids.famA, ["ai_features"], ids.parentA);
    }
  });
});

describe("getMagicPolishStatus and abandonMagicPolishRequest", () => {
  it("the page's readers see the latest request; other families are refused", async () => {
    expect(await getMagicPolishStatus(as(actors.childA), { pageId: ids.childPage })).toBeNull();
    const { request } = await requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" });
    await expect(getMagicPolishStatus(as(actors.parentA), { pageId: ids.childPage })).resolves.toMatchObject({ requestId: request.requestId, status: "queued" });
    await expect(getMagicPolishStatus(as(actors.childB), { pageId: ids.childPage })).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(getMagicPolishStatus(as(actors.parentC), { pageId: ids.childPage })).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("a request that couldn't be queued is given up by the asker; another family can't touch it", async () => {
    const { request } = await requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" });
    await expect(abandonMagicPolishRequest(as(actors.parentC), { pageId: ids.childPage, requestId: request.requestId })).rejects.toBeInstanceOf(AccessDeniedError);
    await abandonMagicPolishRequest(as(actors.childA), { pageId: ids.childPage, requestId: request.requestId });
    await expect(getMagicPolishStatus(as(actors.childA), { pageId: ids.childPage })).resolves.toMatchObject({ status: "failed" });
    // Then the page can be asked again.
    await expect(requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" })).resolves.toMatchObject({ created: true });
  });
});

describe("startMagicPolishRun: the AI job only", () => {
  it("claims the request and returns the original's bytes and the requester's context", async () => {
    const { requestId, start } = await startedRequest();
    expect(start).toMatchObject({
      kind: "run",
      requestId,
      style: "close",
      versionsWanted: 3,
      call: { familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, childProfileId: ids.childA },
      work: { feature: "magic_polish", original: { assetId: original, contentType: "image/png" } },
    });
    if (start.kind === "run" && start.work.feature === "magic_polish") expect([...start.work.original.bytes]).toEqual([...syntheticPng()]);
    const [row] = await db.select().from(magicPolishRequest).where(eq(magicPolishRequest.id, requestId));
    expect(row).toMatchObject({ status: "running", attempts: 1 });
  });

  it.each([
    ["the print job", printJob],
    ["the retention job", retentionJob],
    ["the child who asked", actors.childA],
    ["the family's parent", actors.parentA],
    ["staff", admin],
  ])("refuses %s", async (_who, actor) => {
    const { request } = await requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" });
    await expect(startMagicPolishRun(as(actor), bucket, request.requestId)).rejects.toBeInstanceOf(AccessDeniedError);
    const [row] = await db.select().from(magicPolishRequest).where(eq(magicPolishRequest.id, request.requestId));
    expect(row).toMatchObject({ status: "queued", attempts: 0 });
  });

  it("refuses a request that doesn't exist, as it refuses one it may not run", async () => {
    await expect(startMagicPolishRun(jobCtx(), bucket, crypto.randomUUID())).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("refuses once the family withdrew ai_features (another family's consent never counts)", async () => {
    const { request } = await requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" });
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    try {
      await expect(startMagicPolishRun(jobCtx(), bucket, request.requestId)).rejects.toBeInstanceOf(AccessDeniedError);
    } finally {
      await grant(db, ids.famA, ["ai_features"], ids.parentA);
    }
  });

  it("gives up when the page shows another drawing now, or the attempts are used; a finished request is skipped", async () => {
    const { request } = await requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" });
    await putOriginal("asset-mp-redrawn");
    await db.update(page).set({ drawingAssetId: "asset-mp-redrawn" }).where(eq(page.id, ids.childPage));
    await expect(startMagicPolishRun(jobCtx(), bucket, request.requestId)).resolves.toEqual({ kind: "skip", reason: "drawing_changed" });
    await expect(startMagicPolishRun(jobCtx(), bucket, request.requestId)).resolves.toEqual({ kind: "skip", reason: "finished" });

    const second = await requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" });
    await db.update(magicPolishRequest).set({ attempts: magicPolishMaxAttempts }).where(eq(magicPolishRequest.id, second.request.requestId));
    await expect(startMagicPolishRun(jobCtx(), bucket, second.request.requestId)).resolves.toEqual({ kind: "skip", reason: "attempts_used" });
    await expect(getMagicPolishStatus(as(actors.childA), { pageId: ids.childPage })).resolves.toMatchObject({ status: "failed" });
  });
});

describe("one run at a time (Codex review, PR #112)", () => {
  it("a second delivery can't claim a request another run holds; it can once that run releases it or its lease ends", async () => {
    const { requestId, start } = await startedRequest();
    expect(start.kind).toBe("run");
    await expect(startMagicPolishRun(jobCtx(), bucket, requestId)).resolves.toEqual({ kind: "skip", reason: "in_progress" });
    let [row] = await db.select().from(magicPolishRequest).where(eq(magicPolishRequest.id, requestId));
    expect(row?.attempts).toBe(1);

    // The holder releases it (the queue will retry): the retry claims it with a new token.
    await releaseMagicPolishRun(jobCtx(), { requestId, runId: runOf(requestId) });
    const retry = await startMagicPolishRun(jobCtx(), bucket, requestId);
    expect(retry.kind).toBe("run");
    if (retry.kind !== "run") return;
    expect(retry.runId).not.toBe(runOf(requestId));

    // The old run can no longer store a version or finish it.
    const at = new Date();
    await recordMagicPolishUse(jobCtx(), { requestId, feature: "magic_polish", provider: "openai", model: "synthetic-image-model", occurredAt: at });
    await expect(
      saveMagicPolishVersion(jobCtx(), bucket, { requestId, runId: runOf(requestId), provenance: provenance(at), image: { bytes: syntheticPng().buffer, contentType: "image/png" } }),
    ).rejects.toBeInstanceOf(InvalidInputError);
    await finishMagicPolishRun(jobCtx(), { requestId, runId: runOf(requestId), status: "done" });
    [row] = await db.select().from(magicPolishRequest).where(eq(magicPolishRequest.id, requestId));
    expect(row?.status).toBe("running");

    // A run whose lease ended (it crashed) can be taken over.
    await db.update(magicPolishRequest).set({ leaseUntil: new Date(Date.now() - 1) }).where(eq(magicPolishRequest.id, requestId));
    await expect(startMagicPolishRun(jobCtx(), bucket, requestId)).resolves.toMatchObject({ kind: "run" });
    expect(magicPolishLeaseMs).toBeGreaterThanOrEqual(5 * 60_000);
  });

  it("only the AI job may release", async () => {
    const { requestId } = await startedRequest();
    await expect(releaseMagicPolishRun(as(actors.childA), { requestId, runId: runOf(requestId) })).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(releaseMagicPolishRun(as(printJob), { requestId, runId: runOf(requestId) })).rejects.toBeInstanceOf(AccessDeniedError);
  });
});

describe("cancelMagicPolishRequest: closing a request the job may not run (Codex review, PR #112)", () => {
  it("after consent is withdrawn the job can't run it but closes it, and once consent is back the page can be asked again", async () => {
    const { request } = await requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" });
    await revoke(db, ids.famA, "ai_features", ids.parentA);
    try {
      await expect(startMagicPolishRun(jobCtx(), bucket, request.requestId)).rejects.toBeInstanceOf(AccessDeniedError);
      await cancelMagicPolishRequest(jobCtx(), { requestId: request.requestId });
    } finally {
      await grant(db, ids.famA, ["ai_features"], ids.parentA);
    }
    await expect(getMagicPolishStatus(as(actors.childA), { pageId: ids.childPage })).resolves.toMatchObject({ status: "failed" });
    await expect(requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" })).resolves.toMatchObject({ created: true });
  });

  it("leaves a request another run holds to that run; only the AI job may cancel", async () => {
    const { requestId } = await startedRequest();
    await cancelMagicPolishRequest(jobCtx(), { requestId });
    const [row] = await db.select().from(magicPolishRequest).where(eq(magicPolishRequest.id, requestId));
    expect(row?.status).toBe("running");
    for (const actor of [actors.childA, actors.parentA, printJob, retentionJob, admin]) {
      await expect(cancelMagicPolishRequest(as(actor), { requestId })).rejects.toBeInstanceOf(AccessDeniedError);
    }
  });
});

describe("requestMagicPolish: an abandoned open request never blocks the page", () => {
  it("gives up an open request untouched for 15 minutes when the page is asked again, but not a fresh or held one", async () => {
    const first = await requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" });
    // Fresh: returned, not replaced.
    await expect(requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" })).resolves.toMatchObject({ created: false });
    const old = new Date(Date.now() - magicPolishAbandonedAfterMs - 1000);
    // Held by a live run: still not replaced, however old.
    await db.update(magicPolishRequest).set({ status: "running", updatedAt: old, leaseUntil: new Date(Date.now() + 60_000) }).where(eq(magicPolishRequest.id, first.request.requestId));
    await expect(requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" })).resolves.toMatchObject({ created: false });
    // Untouched and not held: given up, and a new request is made.
    await db.update(magicPolishRequest).set({ leaseUntil: null }).where(eq(magicPolishRequest.id, first.request.requestId));
    const again = await requestMagicPolish(as(actors.childA), { pageId: ids.childPage, style: "close" });
    expect(again.created).toBe(true);
    expect(again.request.requestId).not.toBe(first.request.requestId);
    const [oldRow] = await db.select().from(magicPolishRequest).where(eq(magicPolishRequest.id, first.request.requestId));
    expect(oldRow?.status).toBe("failed");
  });
});

describe("the AI client's data functions, for the requester", () => {
  it("readMagicPolishAiLevel: the requester's level and scope; it drops when the parent lowers it", async () => {
    const { requestId } = await startedRequest();
    await expect(readMagicPolishAiLevel(jobCtx(), { requestId })).resolves.toEqual({ aiLevel: "full", scope: { familyId: ids.famA, bookId: ids.bookA, childProfileId: ids.childA } });
    await db.update(childProfile).set({ aiLevel: "light" }).where(eq(childProfile.id, ids.childA));
    await expect(readMagicPolishAiLevel(jobCtx(), { requestId })).resolves.toMatchObject({ aiLevel: "light" });
    await expect(readMagicPolishAiLevel(as(printJob), { requestId })).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("consumeMagicPolishQuota: the family's and the requesting child's windows", async () => {
    const { requestId } = await startedRequest();
    await expect(consumeMagicPolishQuota(jobCtx(), { requestId, units: 5 })).resolves.toEqual({ allowed: true });
    const windows = await db.select().from(aiQuotaWindow);
    expect(windows.map((w) => [w.scope, w.subjectId, w.units]).sort()).toEqual([
      ["child", ids.childA, 5],
      ["family", ids.famA, 5],
    ]);
    await expect(consumeMagicPolishQuota(jobCtx(), { requestId, units: 20 })).resolves.toEqual({ allowed: false });
    await expect(consumeMagicPolishQuota(as(actors.childA), { requestId, units: 5 })).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("recordMagicPolishUse: one AI-use row as the requesting child, never content", async () => {
    const { requestId } = await startedRequest();
    const at = new Date();
    await recordMagicPolishUse(jobCtx(), { requestId, feature: "magic_polish", provider: "openai", model: "synthetic-image-model", occurredAt: at });
    const rows = await db.select().from(aiUseLog);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, actorType: "child", childProfileId: ids.childA, feature: "magic_polish", provider: "openai" });
    await expect(recordMagicPolishUse(jobCtx(), { requestId, feature: "story_coach" as never, provider: "openai", model: "m", occurredAt: at })).rejects.toBeInstanceOf(InvalidInputError);
    await expect(recordMagicPolishUse(as(retentionJob), { requestId, feature: "magic_polish", provider: "openai", model: "m", occurredAt: at })).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it("recordMagicPolishFlag: an ai_output flag for the review queue, category and page only", async () => {
    const { requestId } = await startedRequest();
    await recordMagicPolishFlag(jobCtx(), { requestId, category: "violence", flaggedAt: new Date() });
    const [flag] = await db.select().from(moderationFlag);
    expect(flag).toMatchObject({ familyId: ids.famA, pageId: ids.childPage, source: "ai_output", category: "violence", aiFeature: "magic_polish", assetId: null });
    await expect(recordMagicPolishFlag(as(actors.parentA), { requestId, category: "violence", flaggedAt: new Date() })).rejects.toBeInstanceOf(AccessDeniedError);
  });
});

describe("saveMagicPolishVersion and moderateMagicPolishVersion", () => {
  it("stores a logged image next to the original, held and never chosen, made by the requester; moderation passing shows it", async () => {
    const { requestId } = await startedRequest();
    const saved = await savedVersion(requestId);
    const [file] = await db.select().from(asset).where(eq(asset.id, saved.assetId));
    expect(file).toMatchObject({ familyId: ids.famA, bookId: ids.bookA, kind: "drawing", status: "ready", moderationStatus: "held", createdByChildProfileId: ids.childA });
    expect(await bucket.get(file!.r2Key)).not.toBeNull();
    const [version] = await db.select().from(aiVersion).where(eq(aiVersion.id, saved.versionId));
    expect(version).toMatchObject({ pageId: ids.childPage, sourceAssetId: original, feature: "magic_polish", chosenAt: null });
    const [row] = await db.select().from(magicPolishRequest).where(eq(magicPolishRequest.id, requestId));
    expect(row?.versionsSaved).toBe(1);
    // Held: not offered yet.
    expect((await listAiVersions(as(actors.childA), { pageId: ids.childPage, slot: "drawing" })).versions).toHaveLength(0);

    await expect(moderateMagicPolishVersion(jobCtx(), bucket, moderatorSaying({ outcome: "passed" }), { requestId, assetId: saved.assetId })).resolves.toEqual({ status: "passed" });
    const state = await listAiVersions(as(actors.childA), { pageId: ids.childPage, slot: "drawing" });
    expect(state.versions.map((v) => v.id)).toEqual([saved.versionId]);
    // Offered, never pre-selected; the original is still shown.
    expect(state.shown).toEqual({ kind: "original", assetId: original });
  });

  it("listMagicPolishVersions: the request's versions and their moderation state, for the AI job only", async () => {
    const { requestId } = await startedRequest();
    const saved = await savedVersion(requestId);
    await expect(listMagicPolishVersions(jobCtx(), { requestId })).resolves.toEqual([{ assetId: saved.assetId, moderation: "held" }]);
    await moderateMagicPolishVersion(jobCtx(), bucket, moderatorSaying({ outcome: "passed" }), { requestId, assetId: saved.assetId });
    await expect(listMagicPolishVersions(jobCtx(), { requestId })).resolves.toEqual([{ assetId: saved.assetId, moderation: "passed" }]);
    for (const actor of [actors.childA, actors.parentC, printJob, admin]) {
      await expect(listMagicPolishVersions(as(actor), { requestId })).rejects.toBeInstanceOf(AccessDeniedError);
    }
  });

  it("a flagged stored image is blocked and goes to the review queue", async () => {
    const { requestId } = await startedRequest();
    const saved = await savedVersion(requestId);
    await expect(moderateMagicPolishVersion(jobCtx(), bucket, moderatorSaying({ outcome: "flagged", category: "violence", severity: "medium" }), { requestId, assetId: saved.assetId })).resolves.toEqual({ status: "blocked" });
    const [flag] = await db.select().from(moderationFlag).where(eq(moderationFlag.assetId, saved.assetId));
    expect(flag).toMatchObject({ source: "image_moderation", status: "open" });
  });

  it("refuses an image with no AI-use row, a request that isn't running, a full request or a changed drawing", async () => {
    const { requestId } = await startedRequest();
    await expect(
      saveMagicPolishVersion(jobCtx(), bucket, { requestId, runId: runOf(requestId), provenance: provenance(new Date()), image: { bytes: syntheticPng().buffer, contentType: "image/png" } }),
    ).rejects.toBeInstanceOf(InvalidInputError);
    for (let i = 0; i < 3; i += 1) await savedVersion(requestId, new Date(Date.now() + i));
    await expect(savedVersion(requestId, new Date(Date.now() + 10))).rejects.toBeInstanceOf(InvalidInputError);
    expect(await db.select().from(aiVersion)).toHaveLength(3);

    const other = await (async () => {
      await finishMagicPolishRun(jobCtx(), { requestId, runId: runOf(requestId), status: "done" });
      return startedRequest();
    })();
    await putOriginal("asset-mp-redrawn-2");
    await db.update(page).set({ drawingAssetId: "asset-mp-redrawn-2" }).where(eq(page.id, ids.childPage));
    await expect(savedVersion(other.requestId)).rejects.toBeInstanceOf(InvalidInputError);
    // The original is never changed by any of it.
    const [p] = await db.select({ id: asset.id }).from(asset).where(eq(asset.id, original));
    expect(p?.id).toBe(original);
  });

  it("refuses other actors, and moderating an asset that isn't this request's version", async () => {
    const { requestId } = await startedRequest();
    await recordMagicPolishUse(jobCtx(), { requestId, feature: "magic_polish", provider: "openai", model: "synthetic-image-model", occurredAt: new Date(0) });
    await expect(
      saveMagicPolishVersion(as(actors.childA), bucket, { requestId, runId: runOf(requestId), provenance: provenance(new Date(0)), image: { bytes: syntheticPng().buffer, contentType: "image/png" } }),
    ).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(moderateMagicPolishVersion(jobCtx(), bucket, moderatorSaying({ outcome: "passed" }), { requestId, assetId: original })).rejects.toBeInstanceOf(InvalidInputError);
    const saved = await savedVersion(requestId);
    await expect(moderateMagicPolishVersion(as(printJob), bucket, moderatorSaying({ outcome: "passed" }), { requestId, assetId: saved.assetId })).rejects.toBeInstanceOf(AccessDeniedError);
  });
});

describe("finishMagicPolishRun", () => {
  it("marks it done once; a finished request stays finished; only the AI job may", async () => {
    const { requestId } = await startedRequest();
    await expect(finishMagicPolishRun(as(actors.childA), { requestId, runId: runOf(requestId), status: "done" })).rejects.toBeInstanceOf(AccessDeniedError);
    await finishMagicPolishRun(jobCtx(), { requestId, runId: runOf(requestId), status: "done" });
    await finishMagicPolishRun(jobCtx(), { requestId, runId: runOf(requestId), status: "failed" });
    const [row] = await db.select().from(magicPolishRequest).where(eq(magicPolishRequest.id, requestId));
    expect(row?.status).toBe("done");
    expect(row?.finishedAt).not.toBeNull();
  });
});

describe("retention: the ai_versions row", () => {
  it("deletes finished requests after the period and never-finished ones after a day, keeps recent ones", async () => {
    const now = Date.now();
    const base = { familyId: ids.famA, bookId: ids.bookA, pageId: ids.childPage, sourceAssetId: original, requestedByChildProfileId: ids.childA, style: "close" as const };
    await db.insert(magicPolishRequest).values([
      { ...base, id: "mp-old-done", status: "done", createdAt: new Date(now - 40 * day), updatedAt: new Date(now - 40 * day), finishedAt: new Date(now - 40 * day) },
      { ...base, id: "mp-recent-done", status: "done", createdAt: new Date(now - day), updatedAt: new Date(now - day), finishedAt: new Date(now - day) },
      { ...base, id: "mp-stale", status: "running", createdAt: new Date(now - 2 * day), updatedAt: new Date(now - 2 * day) },
    ]);
    await purgeIdleAiVersions(as(retentionJob), bucket, now);
    const left = (await db.select({ id: magicPolishRequest.id }).from(magicPolishRequest)).map((r) => r.id);
    expect(left).toEqual(["mp-recent-done"]);
  });

  it("deleting the child who asked deletes their requests", async () => {
    await db.insert(family).values({ id: "fam-mp" });
    await db.insert(parentUser).values({ id: "parent-mp", familyId: "fam-mp", name: "Parent MP", email: "parent-mp@example.test" });
    await grant(db, "fam-mp", ["vpc", "ai_features"], "parent-mp");
    await db.insert(childProfile).values({ id: "kid-mp", familyId: "fam-mp", nickname: "Kid MP", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic", aiLevel: "full" });
    await db.insert(book).values({ id: "book-mp", familyId: "fam-mp", title: "Synthetic Book MP", mode: "co" });
    await db.insert(contributor).values({ id: "c-mp", bookId: "book-mp", childProfileId: "kid-mp", role: "illustrator" });
    await putOriginal("orig-mp", "fam-mp", "book-mp");
    await db.insert(page).values({ id: "p-mp", bookId: "book-mp", position: 0, text: "Synthetic", illustratorContributorId: "c-mp", drawingAssetId: "orig-mp" });
    const kid = child("kid-mp", "fam-mp", "parent-mp");
    const { request } = await requestMagicPolish(as(kid), { pageId: "p-mp", style: "close" });
    await deleteChildProfile(as(parent("parent-mp", "fam-mp", true)), { bucket }, "kid-mp");
    expect(await db.select().from(magicPolishRequest).where(eq(magicPolishRequest.id, request.requestId))).toHaveLength(0);
  });
});
