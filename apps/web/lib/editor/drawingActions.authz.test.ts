import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for saving a page's drawing (SS-73 step 4). The actor
// always comes from the verified session (the kid-mode child first, else the
// parent), never from the input. The data-access layer decides: asset.upload
// (VPC, may add to the book) and page.update (may change the page), tested
// against a local D1 and R2 in packages/db (media.authz and
// pageDrawing.authz). Refusals come back as one generic outcome. Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const createAssetUpload = vi.fn();
const setPageDrawing = vi.fn();
const log = vi.fn();
const moderateStoredImage = vi.fn();
const db = { synthetic: true };
const media = { bucket: { synthetic: true }, signingSecret: "synthetic" };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, media, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@/lib/moderation/server", () => ({ moderateStoredImage: (...args: unknown[]) => moderateStoredImage(...args) }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  createAssetUpload: (...args: unknown[]) => createAssetUpload(...args),
  setPageDrawing: (...args: unknown[]) => setPageDrawing(...args),
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { setPageDrawingAction, startDrawingUploadAction } = await import("./drawingActions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const parentC = { kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: false } as const;

beforeEach(() => {
  for (const fn of [currentChild, currentParent, createAssetUpload, setPageDrawing, log, moderateStoredImage]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
});

describe("startDrawingUploadAction", () => {
  it("allowed: the kid-mode child gets a PNG drawing upload URL for the book, as themselves", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    createAssetUpload.mockResolvedValue({ assetId: "asset-1", url: "/media/token", expiresAt: new Date(0) });
    expect(await startDrawingUploadAction({ bookId: "book-a", byteSize: 1234 })).toEqual({ ok: true, assetId: "asset-1", url: "/media/token" });
    expect(createAssetUpload).toHaveBeenCalledWith({ db, actor: childA }, media, "book-a", { kind: "drawing", contentType: "image/png", byteSize: 1234 });
  });

  it("denied: signed out gets nothing", async () => {
    expect(await startDrawingUploadAction({ bookId: "book-a", byteSize: 1 })).toEqual({ ok: false, reason: "signed_out" });
    expect(createAssetUpload).not.toHaveBeenCalled();
  });

  it("cross-family and no consent: the policy refusal comes back generic, logging only the error name", async () => {
    currentParent.mockResolvedValue(parentC);
    createAssetUpload.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await startDrawingUploadAction({ bookId: "book-a", byteSize: 1 })).toEqual({ ok: false, reason: "failed" });
    createAssetUpload.mockRejectedValue(new AccessDeniedError("consent_required"));
    expect(await startDrawingUploadAction({ bookId: "book-a", byteSize: 1 })).toEqual({ ok: false, reason: "failed" });
    expect(log).toHaveBeenCalledWith("warn", "drawing.upload_refused", { error: "AccessDeniedError" });
  });

  it("refuses bad input without reading the session: another kind, a size over the limit, an actor in the input", async () => {
    for (const input of [{ bookId: "book-a", byteSize: 0 }, { bookId: "book-a", byteSize: 16 * 1024 * 1024 }, { bookId: "book-a", byteSize: 1, kind: "upload" }, { bookId: "book-a", byteSize: 1, actor: parentA }, null]) {
      expect(await startDrawingUploadAction(input)).toEqual({ ok: false, reason: "failed" });
    }
    expect(currentChild).not.toHaveBeenCalled();
  });
});

describe("setPageDrawingAction", () => {
  it("allowed: puts the drawing on the page as the session's child", async () => {
    currentChild.mockResolvedValue(childA);
    setPageDrawing.mockResolvedValue({ pageId: "page-1", drawingAssetId: "asset-1" });
    expect(await setPageDrawingAction({ pageId: "page-1", assetId: "asset-1" })).toEqual({ ok: true });
    expect(setPageDrawing).toHaveBeenCalledWith({ db, actor: childA }, media.bucket, "page-1", "asset-1");
    // SS-107: the saved drawing goes to image moderation, as the same session actor.
    expect(moderateStoredImage).toHaveBeenCalledWith({ db, actor: childA }, "asset-1");
  });

  it("a moderation outcome never changes the save's answer to the child (SS-107)", async () => {
    currentChild.mockResolvedValue(childA);
    setPageDrawing.mockResolvedValue({ pageId: "page-1", drawingAssetId: "asset-1" });
    moderateStoredImage.mockResolvedValue("blocked");
    expect(await setPageDrawingAction({ pageId: "page-1", assetId: "asset-1" })).toEqual({ ok: true });
  });

  it("denied: signed out changes nothing", async () => {
    expect(await setPageDrawingAction({ pageId: "page-1", assetId: "asset-1" })).toEqual({ ok: false, reason: "signed_out" });
    expect(setPageDrawing).not.toHaveBeenCalled();
  });

  it("cross-family, or an asset that isn't a ready drawing of the book: generic failure", async () => {
    currentParent.mockResolvedValue(parentC);
    setPageDrawing.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await setPageDrawingAction({ pageId: "page-1", assetId: "asset-1" })).toEqual({ ok: false, reason: "failed" });
    setPageDrawing.mockRejectedValue(new InvalidInputError("assetId"));
    expect(await setPageDrawingAction({ pageId: "page-1", assetId: "asset-1" })).toEqual({ ok: false, reason: "failed" });
    // A refused save sends nothing to moderation.
    expect(moderateStoredImage).not.toHaveBeenCalled();
  });
});
