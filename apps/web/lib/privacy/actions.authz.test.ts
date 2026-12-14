import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the privacy dashboard server action (SS-66). The
// actor and the family always come from the verified session; the form names
// only the child, and the data-access layer refuses another family's child
// and a closed grown-up PIN gate. Synthetic data only.

const currentParent = vi.fn();
const getBindings = vi.fn();
const deleteChildProfile = vi.fn();
const log = vi.fn();
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: () => getBindings() }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  deleteChildProfile: (...args: unknown[]) => deleteChildProfile(...args),
}));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { deleteChildProfileAction } = await import("./actions");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: true } as const;
const db = { synthetic: true };
const media = { bucket: { synthetic: true }, signingSecret: undefined };

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

beforeEach(() => {
  currentParent.mockReset();
  getBindings.mockReset();
  deleteChildProfile.mockReset();
  log.mockReset();
  getBindings.mockResolvedValue({ db, media, appEnv: "local" });
  deleteChildProfile.mockResolvedValue({ pages: 2, books: 1, files: 3, filesPending: 0 });
});

describe("deleteChildProfileAction", () => {
  it("allowed: deletes the named child as the session's parent, and logs counts only", async () => {
    currentParent.mockResolvedValue(parentA);
    await expect(deleteChildProfileAction(form({ childProfileId: "child-a", confirmDelete: "yes", familyId: "fam-z" }))).rejects.toEqual(
      new Redirected("/settings/privacy?deleted=1"),
    );
    expect(deleteChildProfile).toHaveBeenCalledWith({ db, actor: parentA }, media, "child-a");
    expect(log).toHaveBeenCalledWith("info", "privacy.child_deleted", { pages: 2, books: 1, files: 3, filesPending: 0 });
  });

  it("logs a warning when some files wait for the nightly purge", async () => {
    currentParent.mockResolvedValue(parentA);
    deleteChildProfile.mockResolvedValue({ pages: 0, books: 0, files: 1, filesPending: 1 });
    await expect(deleteChildProfileAction(form({ childProfileId: "child-a", confirmDelete: "yes" }))).rejects.toEqual(
      new Redirected("/settings/privacy?deleted=1"),
    );
    expect(log).toHaveBeenCalledWith("warn", "privacy.child_deleted", expect.objectContaining({ filesPending: 1 }));
  });

  it("a legal hold refuses with a generic outcome (SS-66)", async () => {
    currentParent.mockResolvedValue(parentA);
    const { DeletionOnHoldError } = await import("@storybook-studio/db/access");
    deleteChildProfile.mockRejectedValue(new DeletionOnHoldError());
    await expect(deleteChildProfileAction(form({ childProfileId: "child-a", confirmDelete: "yes" }))).rejects.toEqual(
      new Redirected("/settings/privacy?error=held"),
    );
    expect(log).toHaveBeenCalledWith("warn", "privacy.delete_held", {});
  });

  it("denied: without the confirmation box nothing is deleted", async () => {
    currentParent.mockResolvedValue(parentA);
    await expect(deleteChildProfileAction(form({ childProfileId: "child-a" }))).rejects.toEqual(new Redirected("/settings/privacy?error=confirm"));
    expect(deleteChildProfile).not.toHaveBeenCalled();
  });

  it("denied: signed out or in kid mode, it goes to sign-in without deleting", async () => {
    currentParent.mockResolvedValue(null);
    await expect(deleteChildProfileAction(form({ childProfileId: "child-a", confirmDelete: "yes" }))).rejects.toEqual(new Redirected("/sign-in"));
    expect(deleteChildProfile).not.toHaveBeenCalled();
  });

  it("denied: a closed grown-up PIN gate sends the parent back to unlock it", async () => {
    currentParent.mockResolvedValue({ ...parentA, grownUpPinVerified: false });
    deleteChildProfile.mockRejectedValue(new AccessDeniedError("grown_up_pin_required"));
    await expect(deleteChildProfileAction(form({ childProfileId: "child-a", confirmDelete: "yes" }))).rejects.toEqual(
      new Redirected("/settings/privacy?error=pin"),
    );
  });

  it("cross-family: another family's child is refused by the data-access layer and shown as a generic failure", async () => {
    const parentB = { ...parentA, parentUserId: "parent-b", familyId: "fam-b" };
    currentParent.mockResolvedValue(parentB);
    deleteChildProfile.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(deleteChildProfileAction(form({ childProfileId: "child-a", confirmDelete: "yes" }))).rejects.toEqual(
      new Redirected("/settings/privacy?error=failed"),
    );
    expect(deleteChildProfile).toHaveBeenCalledWith({ db, actor: parentB }, media, "child-a");
    expect(log).toHaveBeenCalledWith("warn", "privacy.delete_refused", { error: "AccessDeniedError", reason: "outside_family" });
  });
});
