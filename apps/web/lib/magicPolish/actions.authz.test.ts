import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the Magic Polish server actions (SS-83). The actor
// always comes from the verified session (the kid-mode child first, else the
// parent), never from the input; the data-access layer decides (own family,
// may change the picture, VPC, ai_features, AI level Full), and refusals come
// back as one generic outcome. A created request goes on the ai-jobs queue
// with its ID only; if it can't be queued it is given up. Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const getBindings = vi.fn();
const requestMagicPolish = vi.fn();
const getMagicPolishStatus = vi.fn();
const abandonMagicPolishRequest = vi.fn();
const log = vi.fn();
const magicPolishOpen = vi.fn();
vi.mock("./open", () => ({ magicPolishOpen: (...args: unknown[]) => magicPolishOpen(...args) }));
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: () => getBindings() }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  requestMagicPolish: (...args: unknown[]) => requestMagicPolish(...args),
  getMagicPolishStatus: (...args: unknown[]) => getMagicPolishStatus(...args),
  abandonMagicPolishRequest: (...args: unknown[]) => abandonMagicPolishRequest(...args),
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { magicPolishStatusAction, requestMagicPolishAction } = await import("./actions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const db = { synthetic: true };
const requestId = "00000000-0000-4000-9000-000000000001";
const queued = { requestId, pageId: "page-1", style: "close", status: "queued", versionsSaved: 0, createdAt: new Date(0) };
let sent: unknown[];

beforeEach(() => {
  for (const fn of [currentChild, currentParent, getBindings, requestMagicPolish, getMagicPolishStatus, abandonMagicPolishRequest, log, magicPolishOpen]) fn.mockReset();
  magicPolishOpen.mockResolvedValue(true);
  sent = [];
  getBindings.mockResolvedValue({ db, aiJobsQueue: { send: async (body: unknown) => void sent.push(body) }, appEnv: "local" });
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
  abandonMagicPolishRequest.mockResolvedValue(undefined);
});

describe("requestMagicPolishAction", () => {
  it("allowed: the kid-mode child asks, as themselves, at the 'My drawing' end by default, and the request ID is queued", async () => {
    currentChild.mockResolvedValue(childA);
    requestMagicPolish.mockResolvedValue({ request: queued, created: true });
    const result = await requestMagicPolishAction({ pageId: "page-1" });
    expect(requestMagicPolish).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-1", style: "close" });
    expect(result).toEqual({ ok: true, request: { status: "queued", versionsSaved: 0 } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ v: 1, kind: "ai-jobs.run", aiRequestId: requestId });
    // IDs only: nothing about the drawing, the page or the child.
    expect(Object.keys(sent[0] as object).sort()).toEqual(["aiRequestId", "enqueuedAt", "jobId", "kind", "v"]);
  });

  it("allowed: the parent asks with a style from the slider; an open request is returned, not queued again", async () => {
    currentParent.mockResolvedValue(parentA);
    requestMagicPolish.mockResolvedValue({ request: { ...queued, style: "storybook", status: "running" }, created: false });
    const result = await requestMagicPolishAction({ pageId: "page-1", style: "storybook" });
    expect(requestMagicPolish).toHaveBeenCalledWith({ db, actor: parentA }, { pageId: "page-1", style: "storybook" });
    expect(result).toEqual({ ok: true, request: { status: "running", versionsSaved: 0 } });
    expect(sent).toHaveLength(0);
  });

  it("denied: signed out, nothing asked", async () => {
    expect(await requestMagicPolishAction({ pageId: "page-1" })).toEqual({ ok: false, reason: "signed_out" });
    expect(requestMagicPolish).not.toHaveBeenCalled();
  });

  it("denied: another family's page, no consent or below Full is one generic failure, and nothing is queued", async () => {
    currentChild.mockResolvedValue(childA);
    for (const error of [new AccessDeniedError("outside_family"), new AccessDeniedError("consent_required"), new InvalidInputError("aiLevel")]) {
      requestMagicPolish.mockRejectedValueOnce(error);
      expect(await requestMagicPolishAction({ pageId: "page-other-family" })).toEqual({ ok: false, reason: "failed" });
    }
    expect(sent).toHaveLength(0);
  });

  it("denied (SS-84): while Magic Polish is closed on the page (below Full, switched off, provider not allowed), nothing is asked or queued", async () => {
    currentChild.mockResolvedValue(childA);
    magicPolishOpen.mockResolvedValue(false);
    expect(await requestMagicPolishAction({ pageId: "page-1" })).toEqual({ ok: false, reason: "failed" });
    expect(magicPolishOpen).toHaveBeenCalledWith({ db, actor: childA }, "page-1");
    expect(requestMagicPolish).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });

  it("refuses a typed prompt, extra fields or an unknown style before anything runs", async () => {
    currentChild.mockResolvedValue(childA);
    for (const input of [{ pageId: "page-1", prompt: "a castle" }, { pageId: "page-1", style: "photo-real" }, { pageId: "" }, null]) {
      expect(await requestMagicPolishAction(input)).toEqual({ ok: false, reason: "failed" });
    }
    expect(requestMagicPolish).not.toHaveBeenCalled();
  });

  it("refuses any slider value that isn't one of the three steps (SS-85)", async () => {
    currentChild.mockResolvedValue(childA);
    for (const style of ["Storybook", "STORYBOOK", "max", "", " close", 2, 0.5, null, ["storybook"], { step: "storybook" }]) {
      expect(await requestMagicPolishAction({ pageId: "page-1", style })).toEqual({ ok: false, reason: "failed" });
    }
    expect(requestMagicPolish).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });

  it("allowed: each of the three steps reaches the request as sent (SS-85)", async () => {
    currentChild.mockResolvedValue(childA);
    for (const style of ["close", "balanced", "storybook"] as const) {
      requestMagicPolish.mockResolvedValueOnce({ request: { ...queued, style }, created: true });
      expect((await requestMagicPolishAction({ pageId: "page-1", style })).ok).toBe(true);
      expect(requestMagicPolish).toHaveBeenLastCalledWith({ db, actor: childA }, { pageId: "page-1", style });
    }
  });

  it("gives the request up when it can't be queued (no queue bound, or the send fails)", async () => {
    currentChild.mockResolvedValue(childA);
    requestMagicPolish.mockResolvedValue({ request: queued, created: true });
    getBindings.mockResolvedValueOnce({ db, aiJobsQueue: undefined, appEnv: "local" });
    expect(await requestMagicPolishAction({ pageId: "page-1" })).toEqual({ ok: false, reason: "failed" });
    getBindings.mockResolvedValueOnce({ db, aiJobsQueue: { send: async () => Promise.reject(new Error("queue down")) }, appEnv: "local" });
    expect(await requestMagicPolishAction({ pageId: "page-1" })).toEqual({ ok: false, reason: "failed" });
    expect(abandonMagicPolishRequest).toHaveBeenCalledTimes(2);
    expect(abandonMagicPolishRequest).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-1", requestId });
  });
});

describe("magicPolishStatusAction", () => {
  it("allowed: the page's reader sees the status and count, nothing else", async () => {
    currentChild.mockResolvedValue(childA);
    getMagicPolishStatus.mockResolvedValue({ ...queued, status: "done", versionsSaved: 3 });
    expect(await magicPolishStatusAction({ pageId: "page-1" })).toEqual({ ok: true, request: { status: "done", versionsSaved: 3 } });
    expect(getMagicPolishStatus).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-1" });
    getMagicPolishStatus.mockResolvedValue(null);
    expect(await magicPolishStatusAction({ pageId: "page-1" })).toEqual({ ok: true, request: null });
  });

  it("denied: signed out, or another family's page", async () => {
    expect(await magicPolishStatusAction({ pageId: "page-1" })).toEqual({ ok: false, reason: "signed_out" });
    currentParent.mockResolvedValue(parentA);
    getMagicPolishStatus.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await magicPolishStatusAction({ pageId: "page-other-family" })).toEqual({ ok: false, reason: "failed" });
  });
});
