import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the AI-version server actions (SS-86). The actor
// always comes from the verified session (the kid-mode child first, else the
// parent), never from the input; the data-access layer decides (own family,
// may change the page, VPC, ai_features for choosing, never for undo), and
// refusals come back as one generic outcome. Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const getBindings = vi.fn();
const chooseAiVersion = vi.fn();
const keepOriginalDrawing = vi.fn();
const issueAssetDownloadUrl = vi.fn();
const log = vi.fn();
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: () => getBindings() }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  chooseAiVersion: (...args: unknown[]) => chooseAiVersion(...args),
  keepOriginalDrawing: (...args: unknown[]) => keepOriginalDrawing(...args),
  issueAssetDownloadUrl: (...args: unknown[]) => issueAssetDownloadUrl(...args),
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { chooseAiVersionAction, keepOriginalDrawingAction } = await import("./actions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const db = { synthetic: true };
const media = { bucket: { synthetic: true }, signingSecret: "synthetic" };
const version = {
  id: "v1",
  pageId: "page-1",
  slot: "drawing",
  assetId: "asset-ai-1",
  sourceAssetId: "asset-original",
  provenance: { feature: "magic_polish", provider: "synthetic", model: "synthetic-image-model", generatedAt: new Date(0) },
  chosen: true,
};
const chosenState = { pageId: "page-1", slot: "drawing", originalAssetId: "asset-original", versions: [version], shown: { kind: "ai_version", assetId: "asset-ai-1", version } };
const originalState = { ...chosenState, versions: [{ ...version, chosen: false }], shown: { kind: "original", assetId: "asset-original" } };

beforeEach(() => {
  for (const fn of [currentChild, currentParent, getBindings, chooseAiVersion, keepOriginalDrawing, issueAssetDownloadUrl, log]) fn.mockReset();
  getBindings.mockResolvedValue({ db, media, appEnv: "local" });
  issueAssetDownloadUrl.mockImplementation(async (_ctx: unknown, _media: unknown, assetId: string) => ({ url: `/media/token-for-${assetId}`, expiresAt: new Date(0) }));
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
});

describe("chooseAiVersionAction", () => {
  it("allowed: the kid-mode child chooses, as themselves, and gets signed URLs and the AI label back", async () => {
    currentChild.mockResolvedValue(childA);
    chooseAiVersion.mockResolvedValue(chosenState);
    const result = await chooseAiVersionAction({ pageId: "page-1", versionId: "v1" });
    expect(chooseAiVersion).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-1", slot: "drawing", versionId: "v1" });
    expect(result).toEqual({
      ok: true,
      picture: {
        pageId: "page-1",
        originalImageUrl: "/media/token-for-asset-original",
        shownVersionId: "v1",
        versions: [{ id: "v1", name: "Version 1", feature: "magic_polish", imageUrl: "/media/token-for-asset-ai-1", inBook: true, label: { text: "AI helper", kidText: "A computer helped with this." } }],
      },
    });
    // Every image URL is issued through the policy layer for the same actor.
    for (const call of issueAssetDownloadUrl.mock.calls) expect(call[0]).toEqual({ db, actor: childA });
  });

  it("allowed: a parent helping uses their own session", async () => {
    currentParent.mockResolvedValue(parentA);
    chooseAiVersion.mockResolvedValue(chosenState);
    await chooseAiVersionAction({ pageId: "page-1", versionId: "v1" });
    expect(chooseAiVersion).toHaveBeenCalledWith({ db, actor: parentA }, expect.anything());
  });

  it("denied: signed out, nothing is called", async () => {
    expect(await chooseAiVersionAction({ pageId: "page-1", versionId: "v1" })).toEqual({ ok: false, reason: "signed_out" });
    expect(chooseAiVersion).not.toHaveBeenCalled();
  });

  it("denied: another family's page (cross-family) or no ai_features consent comes back generic", async () => {
    currentChild.mockResolvedValue(childA);
    chooseAiVersion.mockRejectedValueOnce(new AccessDeniedError("outside_family"));
    expect(await chooseAiVersionAction({ pageId: "page-b", versionId: "v-b" })).toEqual({ ok: false, reason: "failed" });
    chooseAiVersion.mockRejectedValueOnce(new AccessDeniedError("consent_required"));
    expect(await chooseAiVersionAction({ pageId: "page-1", versionId: "v1" })).toEqual({ ok: false, reason: "failed" });
    chooseAiVersion.mockRejectedValueOnce(new InvalidInputError("versionId"));
    expect(await chooseAiVersionAction({ pageId: "page-1", versionId: "stale" })).toEqual({ ok: false, reason: "failed" });
    expect(log).toHaveBeenCalledWith("warn", "ai_version.refused", { error: "AccessDeniedError" });
  });

  it("rejects input that names a family, child or slot, before any data access", async () => {
    currentChild.mockResolvedValue(childA);
    expect(await chooseAiVersionAction({ pageId: "page-1", versionId: "v1", familyId: "fam-b" })).toEqual({ ok: false, reason: "failed" });
    expect(await chooseAiVersionAction({ pageId: "page-1" })).toEqual({ ok: false, reason: "failed" });
    expect(await chooseAiVersionAction("page-1")).toEqual({ ok: false, reason: "failed" });
    expect(chooseAiVersion).not.toHaveBeenCalled();
  });
});

describe("keepOriginalDrawingAction (one-tap undo)", () => {
  it("allowed: puts the original back for the session's child", async () => {
    currentChild.mockResolvedValue(childA);
    keepOriginalDrawing.mockResolvedValue(originalState);
    const result = await keepOriginalDrawingAction({ pageId: "page-1" });
    expect(keepOriginalDrawing).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-1", slot: "drawing" });
    expect(result).toMatchObject({ ok: true, picture: { shownVersionId: null, originalImageUrl: "/media/token-for-asset-original" } });
  });

  it("denied: signed out, cross-family and malformed input", async () => {
    expect(await keepOriginalDrawingAction({ pageId: "page-1" })).toEqual({ ok: false, reason: "signed_out" });
    currentParent.mockResolvedValue(parentA);
    keepOriginalDrawing.mockRejectedValueOnce(new AccessDeniedError("outside_family"));
    expect(await keepOriginalDrawingAction({ pageId: "page-b" })).toEqual({ ok: false, reason: "failed" });
    expect(await keepOriginalDrawingAction({ pageId: "" })).toEqual({ ok: false, reason: "failed" });
    expect(keepOriginalDrawing).toHaveBeenCalledTimes(1);
  });

  it("lets unexpected errors through, so they fail loudly", async () => {
    currentChild.mockResolvedValue(childA);
    keepOriginalDrawing.mockRejectedValueOnce(new Error("synthetic D1 failure"));
    await expect(keepOriginalDrawingAction({ pageId: "page-1" })).rejects.toThrow("synthetic D1 failure");
  });
});
