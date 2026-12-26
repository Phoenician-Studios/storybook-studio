import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the page picture server actions (SS-237). The actor
// always comes from the verified session (the kid-mode child first, else the
// parent), never from the input, and the page is the only input. A created
// request goes on the ai-jobs queue with its ID only. Synthetic data only.

const mocks = {
  currentChild: vi.fn(),
  currentParent: vi.fn(),
  getBindings: vi.fn(),
  requestPagePicture: vi.fn(),
  getMagicPolishStatus: vi.fn(),
  abandonMagicPolishRequest: vi.fn(),
  pagePicturesOpen: vi.fn(),
};
vi.mock("@/lib/magicPolish/open", () => ({ pagePicturesOpen: (...args: unknown[]) => mocks.pagePicturesOpen(...args) }));
vi.mock("@/lib/auth", () => ({ currentChild: () => mocks.currentChild(), currentParent: () => mocks.currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: () => mocks.getBindings() }));
vi.mock("@/lib/log", () => ({ serverLog: { log: () => {} }, errorName: () => "synthetic" }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  requestPagePicture: (...args: unknown[]) => mocks.requestPagePicture(...args),
  getMagicPolishStatus: (...args: unknown[]) => mocks.getMagicPolishStatus(...args),
  abandonMagicPolishRequest: (...args: unknown[]) => mocks.abandonMagicPolishRequest(...args),
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { pagePictureStatusAction, requestPagePictureAction } = await import("./actions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const db = { synthetic: true };
const requestId = "00000000-0000-4000-9000-000000000001";
const queued = { requestId, pageId: "page-1", style: "storybook", status: "queued", versionsSaved: 0, createdAt: new Date(0) };
let sent: unknown[];

beforeEach(() => {
  for (const fn of Object.values(mocks)) fn.mockReset();
  sent = [];
  mocks.pagePicturesOpen.mockResolvedValue(true);
  mocks.getBindings.mockResolvedValue({ db, aiJobsQueue: { send: async (body: unknown) => void sent.push(body) } });
  mocks.currentChild.mockResolvedValue(null);
  mocks.currentParent.mockResolvedValue(null);
  mocks.abandonMagicPolishRequest.mockResolvedValue(undefined);
});

describe("requestPagePictureAction", () => {
  it("allowed: the kid-mode child, else the parent, as themselves; only the request ID is queued", async () => {
    mocks.currentParent.mockResolvedValue(parentA);
    mocks.requestPagePicture.mockResolvedValue({ request: queued, created: true });
    expect(await requestPagePictureAction({ pageId: "page-1" })).toEqual({ ok: true, request: { status: "queued", versionsSaved: 0 } });
    expect(mocks.requestPagePicture).toHaveBeenLastCalledWith({ db, actor: parentA }, { pageId: "page-1" });
    expect(Object.keys(sent[0] as object).sort()).toEqual(["aiRequestId", "enqueuedAt", "jobId", "kind", "v"]);
    mocks.currentChild.mockResolvedValue(childA);
    mocks.requestPagePicture.mockResolvedValue({ request: { ...queued, status: "running" }, created: false });
    expect(await requestPagePictureAction({ pageId: "page-1" })).toMatchObject({ ok: true, request: { status: "running" } });
    expect(mocks.requestPagePicture).toHaveBeenLastCalledWith({ db, actor: childA }, { pageId: "page-1" });
    // Already open: not queued again.
    expect(sent).toHaveLength(1);
  });

  it("denied: signed out, closed on the page, another family, no consent or below Full; nothing is queued and none says why", async () => {
    expect(await requestPagePictureAction({ pageId: "page-1" })).toEqual({ ok: false, reason: "signed_out" });
    mocks.currentChild.mockResolvedValue(childA);
    mocks.pagePicturesOpen.mockResolvedValueOnce(false);
    expect(await requestPagePictureAction({ pageId: "page-1" })).toEqual({ ok: false, reason: "failed" });
    expect(mocks.requestPagePicture).not.toHaveBeenCalled();
    for (const error of [new AccessDeniedError("outside_family"), new AccessDeniedError("consent_required"), new InvalidInputError("aiLevel")]) {
      mocks.requestPagePicture.mockRejectedValueOnce(error);
      expect(await requestPagePictureAction({ pageId: "page-1" })).toEqual({ ok: false, reason: "failed" });
    }
    expect(sent).toHaveLength(0);
  });

  it("explains only what the author can put right: no words, or a layout without a picture", async () => {
    mocks.currentChild.mockResolvedValue(childA);
    mocks.requestPagePicture.mockRejectedValueOnce(new InvalidInputError("text"));
    expect(await requestPagePictureAction({ pageId: "page-1" })).toEqual({ ok: false, reason: "no_words" });
    mocks.requestPagePicture.mockRejectedValueOnce(new InvalidInputError("layout"));
    expect(await requestPagePictureAction({ pageId: "page-1" })).toEqual({ ok: false, reason: "words_only" });
  });

  it("refuses a typed prompt, or words sent from the browser", async () => {
    mocks.currentChild.mockResolvedValue(childA);
    for (const input of [{ pageId: "page-1", prompt: "a castle" }, { pageId: "page-1", text: "words" }, { pageId: "" }, null]) {
      expect(await requestPagePictureAction(input)).toEqual({ ok: false, reason: "failed" });
    }
    expect(mocks.requestPagePicture).not.toHaveBeenCalled();
  });

  it("gives the request up when it can't be queued", async () => {
    mocks.currentChild.mockResolvedValue(childA);
    mocks.requestPagePicture.mockResolvedValue({ request: queued, created: true });
    mocks.getBindings.mockResolvedValue({ db, aiJobsQueue: undefined });
    expect(await requestPagePictureAction({ pageId: "page-1" })).toEqual({ ok: false, reason: "failed" });
    expect(mocks.abandonMagicPolishRequest).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-1", requestId });
  });
});

describe("pagePictureStatusAction", () => {
  it("allowed: the page's reader sees the page picture request's status and count only", async () => {
    mocks.currentChild.mockResolvedValue(childA);
    mocks.getMagicPolishStatus.mockResolvedValue({ ...queued, status: "done", versionsSaved: 2 });
    expect(await pagePictureStatusAction({ pageId: "page-1" })).toEqual({ ok: true, request: { status: "done", versionsSaved: 2 } });
    expect(mocks.getMagicPolishStatus).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-1", feature: "page_picture" });
  });

  it("denied: signed out, or another family's page", async () => {
    expect(await pagePictureStatusAction({ pageId: "page-1" })).toEqual({ ok: false, reason: "signed_out" });
    mocks.currentParent.mockResolvedValue(parentA);
    mocks.getMagicPolishStatus.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await pagePictureStatusAction({ pageId: "page-other" })).toEqual({ ok: false, reason: "failed" });
  });
});
