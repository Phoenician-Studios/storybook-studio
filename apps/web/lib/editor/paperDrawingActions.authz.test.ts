import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the paper-drawing server actions (SS-74). The actor
// always comes from the verified session (the kid-mode child first, else the
// parent), never from the input. Uploading and processing are off unless
// photo upload is on for the family (the Images binding and the
// `paper-drawing-upload` flag); the data-access layer then decides
// (page.illustrate and asset.upload with VPC; the uploader processes;
// book.read lists; asset.delete removes), tested against a local D1 and R2 in
// packages/db (paperDrawings.authz). Refusals come back as one generic
// outcome. Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const createPaperDrawingUpload = vi.fn();
const processPaperDrawing = vi.fn();
const listPaperDrawings = vi.fn();
const deletePaperDrawing = vi.fn();
const processorFor = vi.fn();
const moderate = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
const media = { bucket: { synthetic: true }, signingSecret: "synthetic" };
const processor = { process: vi.fn() };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, media, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
const processorForFn = (...args: unknown[]) => processorFor(...args);
const uploadsOpenFn = async (familyId: string) => (await processorFor(familyId)) !== null;
vi.mock("@/lib/paperDrawing/server", () => ({ paperDrawingProcessorFor: processorForFn, paperDrawingUploadsOpen: uploadsOpenFn }));
vi.mock("@/lib/moderation/server", () => ({ moderateStoredImage: (...args: unknown[]) => moderate(...args) }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  createPaperDrawingUpload: (...args: unknown[]) => createPaperDrawingUpload(...args),
  processPaperDrawing: (...args: unknown[]) => processPaperDrawing(...args),
  listPaperDrawings: (...args: unknown[]) => listPaperDrawings(...args),
  deletePaperDrawing: (...args: unknown[]) => deletePaperDrawing(...args),
}));

const { AccessDeniedError, DeletionOnHoldError, InvalidInputError, PaperDrawingUploadsOffError } = await import("@storybook-studio/db/access");
const { listPaperDrawingsAction, processPaperDrawingAction, removePaperDrawingAction, startPaperDrawingUploadAction } = await import("./paperDrawingActions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const parentC = { kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: false } as const;
const upload = { pageId: "page-1", contentType: "image/jpeg", byteSize: 1234 };
const view = { id: "paper-1", original: { url: null, hidden: true }, cleaned: { url: null, hidden: true }, canRemove: true, uploadedAt: new Date(0), awaitingModeration: [] as string[] };

beforeEach(() => {
  for (const fn of [currentChild, currentParent, createPaperDrawingUpload, processPaperDrawing, listPaperDrawings, deletePaperDrawing, processorFor, moderate, log]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
  processorFor.mockResolvedValue(processor);
});

describe("startPaperDrawingUploadAction", () => {
  it("allowed: the kid-mode child gets an upload URL for a photo, as themselves", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    createPaperDrawingUpload.mockResolvedValue({ paperDrawingId: "paper-1", url: "/media/token", expiresAt: new Date(0) });
    expect(await startPaperDrawingUploadAction(upload)).toEqual({ ok: true, paperDrawingId: "paper-1", url: "/media/token" });
    // The data-access layer asks the gate for the book's family (packages/db paperDrawings.authz).
    expect(createPaperDrawingUpload).toHaveBeenCalledWith({ db, actor: childA }, media, "page-1", { contentType: "image/jpeg", byteSize: 1234 }, uploadsOpenFn);
  });

  it("off: the book's family has photo upload off (no Images binding, or the flag off)", async () => {
    currentParent.mockResolvedValue(parentA);
    createPaperDrawingUpload.mockRejectedValueOnce(new PaperDrawingUploadsOffError());
    expect(await startPaperDrawingUploadAction(upload)).toEqual({ ok: false, reason: "off" });
  });

  it("the gate it hands over is open only where the processor exists for that family", async () => {
    processorFor.mockImplementation(async (familyId: string) => (familyId === "fam-a" ? processor : null));
    expect(await uploadsOpenFn("fam-a")).toBe(true);
    expect(await uploadsOpenFn("fam-b")).toBe(false);
  });

  it("denied: signed out gets nothing", async () => {
    expect(await startPaperDrawingUploadAction(upload)).toEqual({ ok: false, reason: "signed_out" });
    expect(createPaperDrawingUpload).not.toHaveBeenCalled();
  });

  it("refuses SVG, HEIC, an empty or too-big photo and extra fields before anything else", async () => {
    currentParent.mockResolvedValue(parentA);
    for (const bad of [
      { ...upload, contentType: "image/svg+xml" },
      { ...upload, contentType: "image/heic" },
      { ...upload, byteSize: 0 },
      { ...upload, byteSize: 16 * 1024 * 1024 },
      { ...upload, familyId: "fam-c" },
    ]) {
      expect(await startPaperDrawingUploadAction(bad)).toEqual({ ok: false, reason: "failed" });
    }
    expect(createPaperDrawingUpload).not.toHaveBeenCalled();
  });

  it("cross-family and no consent: the refusal comes back generic, logging only the error name", async () => {
    currentParent.mockResolvedValue(parentC);
    for (const reason of ["outside_family", "consent_required"] as const) {
      createPaperDrawingUpload.mockRejectedValueOnce(new AccessDeniedError(reason));
      expect(await startPaperDrawingUploadAction(upload)).toEqual({ ok: false, reason: "failed" });
    }
    expect(log).toHaveBeenCalledWith("warn", "paper_drawing.upload_refused", { error: "AccessDeniedError" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("fam-c");
  });
});

describe("processPaperDrawingAction", () => {
  it("allowed: processes as the session actor, then runs image moderation on each stored picture", async () => {
    currentChild.mockResolvedValue(childA);
    processPaperDrawing.mockResolvedValue({ view, storedAssetIds: ["asset-o", "asset-c"] });
    expect(await processPaperDrawingAction({ paperDrawingId: "paper-1" })).toEqual({
      ok: true,
      drawing: { id: "paper-1", original: { url: null }, cleaned: { url: null }, canRemove: true },
    });
    expect(processPaperDrawing).toHaveBeenCalledWith({ db, actor: childA }, media, processorForFn, "paper-1");
    expect(moderate.mock.calls).toEqual([
      [{ db, actor: childA }, "asset-o"],
      [{ db, actor: childA }, "asset-c"],
    ]);
  });

  it("off: nothing is processed while photo upload is off for the book's family", async () => {
    currentChild.mockResolvedValue(childA);
    processPaperDrawing.mockRejectedValueOnce(new PaperDrawingUploadsOffError());
    expect(await processPaperDrawingAction({ paperDrawingId: "paper-1" })).toEqual({ ok: false, reason: "off" });
    expect(moderate).not.toHaveBeenCalled();
  });

  it("denied: signed out, someone else's drawing, another family, or a photo it can't read", async () => {
    expect(await processPaperDrawingAction({ paperDrawingId: "paper-1" })).toEqual({ ok: false, reason: "signed_out" });
    currentParent.mockResolvedValue(parentC);
    processPaperDrawing.mockRejectedValueOnce(new AccessDeniedError("outside_family"));
    expect(await processPaperDrawingAction({ paperDrawingId: "paper-1" })).toEqual({ ok: false, reason: "failed" });
    processPaperDrawing.mockRejectedValueOnce(new InvalidInputError("image"));
    expect(await processPaperDrawingAction({ paperDrawingId: "paper-1" })).toEqual({ ok: false, reason: "failed" });
    // A failure in the clean-up service is also one generic outcome.
    processPaperDrawing.mockRejectedValueOnce(new Error("images down"));
    expect(await processPaperDrawingAction({ paperDrawingId: "paper-1" })).toEqual({ ok: false, reason: "failed" });
    expect(moderate).not.toHaveBeenCalled();
  });
});

describe("listPaperDrawingsAction", () => {
  it("allowed whatever the flag: the family sees what it uploaded", async () => {
    currentParent.mockResolvedValue(parentA);
    processorFor.mockResolvedValue(null);
    listPaperDrawings.mockResolvedValue([{ ...view, cleaned: null, original: { url: "/media/t", hidden: false } }]);
    expect(await listPaperDrawingsAction({ bookId: "book-1" })).toEqual({
      ok: true,
      drawings: [{ id: "paper-1", original: { url: "/media/t" }, cleaned: null, canRemove: true }],
    });
    expect(listPaperDrawings).toHaveBeenCalledWith({ db, actor: parentA }, media, "book-1");
  });

  it("retries image moderation on pictures still held that this actor may send, then lists again when one changed", async () => {
    currentParent.mockResolvedValue(parentA);
    listPaperDrawings
      .mockResolvedValueOnce([{ ...view, awaitingModeration: ["asset-o", "asset-c"] }])
      .mockResolvedValueOnce([{ ...view, original: { url: "/media/o", hidden: false } }]);
    moderate.mockResolvedValueOnce("passed").mockResolvedValueOnce("held");
    const result = await listPaperDrawingsAction({ bookId: "book-1" });
    expect(moderate.mock.calls).toEqual([
      [{ db, actor: parentA }, "asset-o"],
      [{ db, actor: parentA }, "asset-c"],
    ]);
    expect(listPaperDrawings).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ ok: true, drawings: [{ original: { url: "/media/o" } }] });
  });

  it("lists once when moderation is off (no check ran)", async () => {
    currentParent.mockResolvedValue(parentA);
    listPaperDrawings.mockResolvedValue([{ ...view, awaitingModeration: ["asset-o"] }]);
    moderate.mockResolvedValue(null);
    await listPaperDrawingsAction({ bookId: "book-1" });
    expect(listPaperDrawings).toHaveBeenCalledTimes(1);
  });

  it("denied: signed out, and another family's book comes back generic", async () => {
    expect(await listPaperDrawingsAction({ bookId: "book-1" })).toEqual({ ok: false, reason: "signed_out" });
    currentParent.mockResolvedValue(parentC);
    listPaperDrawings.mockRejectedValueOnce(new AccessDeniedError("outside_family"));
    expect(await listPaperDrawingsAction({ bookId: "book-1" })).toEqual({ ok: false, reason: "failed" });
  });
});

describe("removePaperDrawingAction", () => {
  it("allowed: deletes as the session actor", async () => {
    currentParent.mockResolvedValue(parentA);
    expect(await removePaperDrawingAction({ paperDrawingId: "paper-1" })).toEqual({ ok: true });
    expect(deletePaperDrawing).toHaveBeenCalledWith({ db, actor: parentA }, media.bucket, "paper-1");
  });

  it("denied: signed out, another family, and a legal hold all come back generic", async () => {
    expect(await removePaperDrawingAction({ paperDrawingId: "paper-1" })).toEqual({ ok: false, reason: "signed_out" });
    currentParent.mockResolvedValue(parentC);
    deletePaperDrawing.mockRejectedValueOnce(new AccessDeniedError("outside_family"));
    expect(await removePaperDrawingAction({ paperDrawingId: "paper-1" })).toEqual({ ok: false, reason: "failed" });
    deletePaperDrawing.mockRejectedValueOnce(new DeletionOnHoldError());
    expect(await removePaperDrawingAction({ paperDrawingId: "paper-1" })).toEqual({ ok: false, reason: "failed" });
  });
});
