import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the page version server action (SS-76). The actor is
// the verified session (the kid-mode child first, else the parent), never the
// request; the data-access layer checks each part it restores (tested against
// a local D1 in packages/db pageVersions.authz). Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const restorePageVersion = vi.fn();
const keepPageVersion = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  restorePageVersion: (...args: unknown[]) => restorePageVersion(...args),
  keepPageVersion: (...args: unknown[]) => keepPageVersion(...args),
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { keepPageVersionAction, restorePageVersionAction } = await import("./versionActions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const parentC = { kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: false } as const;
const input = { pageId: "page-1", versionId: "version-1" };

beforeEach(() => {
  for (const fn of [currentChild, currentParent, restorePageVersion, keepPageVersion, log]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
});

describe("keepPageVersionAction (SS-238)", () => {
  it("allowed: the kid-mode child first, else the parent", async () => {
    currentParent.mockResolvedValue(parentA);
    expect(await keepPageVersionAction({ pageId: "page-1" })).toEqual({ ok: true });
    expect(keepPageVersion).toHaveBeenLastCalledWith({ db, actor: parentA }, "page-1");
    currentChild.mockResolvedValue(childA);
    await keepPageVersionAction({ pageId: "page-1" });
    expect(keepPageVersion).toHaveBeenLastCalledWith({ db, actor: childA }, "page-1");
  });

  it("denied: another family, signed out and bad input; other errors aren't swallowed", async () => {
    expect(await keepPageVersionAction({ pageId: "page-1" })).toEqual({ ok: false });
    currentParent.mockResolvedValue(parentC);
    expect(await keepPageVersionAction({ pageId: "page-1", actor: "parent-a" })).toEqual({ ok: false });
    expect(keepPageVersion).not.toHaveBeenCalled();
    keepPageVersion.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await keepPageVersionAction({ pageId: "page-1" })).toEqual({ ok: false });
    expect(log).toHaveBeenCalledWith("warn", "page.keep_refused", { error: "AccessDeniedError" });
    keepPageVersion.mockRejectedValue(new Error("D1 down"));
    await expect(keepPageVersionAction({ pageId: "page-1" })).rejects.toThrow("D1 down");
  });
});

describe("restorePageVersionAction", () => {
  it("allowed: the kid-mode child restores as themselves, even with a parent session underneath", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    restorePageVersion.mockResolvedValue({ textCheck: { personalInfo: false } });
    expect(await restorePageVersionAction(input)).toEqual({ ok: true, personalInfo: false });
    expect(restorePageVersion).toHaveBeenCalledWith({ db, actor: childA }, "page-1", "version-1");
  });

  it("allowed: the family's parent; the story-text filter's finding comes back", async () => {
    currentParent.mockResolvedValue(parentA);
    restorePageVersion.mockResolvedValue({ textCheck: { personalInfo: true } });
    expect(await restorePageVersionAction(input)).toEqual({ ok: true, personalInfo: true });
    expect(restorePageVersion).toHaveBeenCalledWith({ db, actor: parentA }, "page-1", "version-1");
  });

  it("denied: another family's parent gets a generic failure, logged by error name only", async () => {
    currentParent.mockResolvedValue(parentC);
    restorePageVersion.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await restorePageVersionAction(input)).toEqual({ ok: false, reason: "failed" });
    expect(log).toHaveBeenCalledWith("warn", "page.restore_refused", { error: "AccessDeniedError" });
  });

  it("a page that changed meanwhile, or already matches, says so", async () => {
    currentParent.mockResolvedValue(parentA);
    restorePageVersion.mockRejectedValue(new InvalidInputError("page_changed"));
    expect(await restorePageVersionAction(input)).toEqual({ ok: false, reason: "changed" });
    restorePageVersion.mockRejectedValue(new InvalidInputError("versionId"));
    expect(await restorePageVersionAction(input)).toEqual({ ok: false, reason: "failed" });
  });

  it("signed out reaches nothing; bad input reaches nothing; other errors aren't swallowed", async () => {
    expect(await restorePageVersionAction(input)).toEqual({ ok: false, reason: "signed_out" });
    currentParent.mockResolvedValue(parentA);
    expect(await restorePageVersionAction({ ...input, actor: "parent-c" })).toEqual({ ok: false, reason: "failed" });
    expect(await restorePageVersionAction({ pageId: "", versionId: "v" })).toEqual({ ok: false, reason: "failed" });
    expect(restorePageVersion).not.toHaveBeenCalled();
    restorePageVersion.mockRejectedValue(new Error("D1 down"));
    await expect(restorePageVersionAction(input)).rejects.toThrow("D1 down");
  });
});
