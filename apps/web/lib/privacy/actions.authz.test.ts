import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the privacy dashboard server action (SS-66). The
// actor and the family always come from the verified session; the form names
// only the child, and the data-access layer refuses another family's child
// and a closed grown-up PIN gate. Synthetic data only.

const currentParent = vi.fn();
const getBindings = vi.fn();
const deleteChildProfile = vi.fn();
const deleteFamilyAccount = vi.fn();
const getParentAuth = vi.fn();
const log = vi.fn();
const requestHeaders = new Headers({ cookie: "storybook-local.session_token=synthetic" });
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent(), getParentAuth: () => getParentAuth() }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("@/lib/bindings", () => ({ getBindings: () => getBindings() }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  deleteChildProfile: (...args: unknown[]) => deleteChildProfile(...args),
  deleteFamilyAccount: (...args: unknown[]) => deleteFamilyAccount(...args),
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
const { deleteAccountAction, deleteChildProfileAction } = await import("./actions");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: true } as const;
const db = { synthetic: true };
const media = { bucket: { synthetic: true }, signingSecret: undefined };
const authStub = { syntheticAuth: true };

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

beforeEach(() => {
  currentParent.mockReset();
  getBindings.mockReset();
  deleteChildProfile.mockReset();
  deleteFamilyAccount.mockReset();
  getParentAuth.mockReset();
  log.mockReset();
  getParentAuth.mockResolvedValue({ auth: authStub, db });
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

// Deleting the whole account (SS-165). The form carries only the password and
// the tick; the session (the request's cookie) says who and which family. The
// data-access layer checks the session, the policy (own family, grown-up PIN)
// and the password, and a legal hold. The password is never logged.
describe("deleteAccountAction", () => {
  const password = "synthetic password";
  const ok = { password, confirmDeleteAccount: "yes" };

  it("allowed: deletes the session's own family with the password, signs out to the confirmation page, logs counts only", async () => {
    deleteFamilyAccount.mockResolvedValue({ status: "deleted", children: 2, books: 3, files: 4, filesPending: 0 });
    await expect(deleteAccountAction(form(ok))).rejects.toEqual(new Redirected("/account-deleted"));
    expect(deleteFamilyAccount).toHaveBeenCalledWith(authStub, db, media, requestHeaders, { password });
    expect(log).toHaveBeenCalledWith("info", "privacy.account_deleted", { children: 2, books: 3, files: 4, filesPending: 0 });
    expect(JSON.stringify(log.mock.calls)).not.toContain(password);
  });

  it("cross-family: never takes a family or parent from the form, only the session's cookie", async () => {
    deleteFamilyAccount.mockResolvedValue({ status: "deleted", children: 0, books: 0, files: 0, filesPending: 0 });
    await expect(deleteAccountAction(form({ ...ok, familyId: "fam-b", parentUserId: "parent-b" }))).rejects.toEqual(new Redirected("/account-deleted"));
    expect(deleteFamilyAccount).toHaveBeenCalledWith(authStub, db, media, requestHeaders, { password });
  });

  it("denied: without the tick or the password nothing is deleted", async () => {
    await expect(deleteAccountAction(form({ password }))).rejects.toEqual(new Redirected("/settings/privacy?accountError=confirm#delete-account"));
    await expect(deleteAccountAction(form({ confirmDeleteAccount: "yes" }))).rejects.toEqual(new Redirected("/settings/privacy?accountError=confirm#delete-account"));
    expect(deleteFamilyAccount).not.toHaveBeenCalled();
  });

  it("denied: a wrong password or too many tries come back to the form; the password isn't logged", async () => {
    deleteFamilyAccount.mockResolvedValue({ status: "wrong_password" });
    await expect(deleteAccountAction(form(ok))).rejects.toEqual(new Redirected("/settings/privacy?accountError=wrong_password#delete-account"));
    deleteFamilyAccount.mockResolvedValue({ status: "rate_limited" });
    await expect(deleteAccountAction(form(ok))).rejects.toEqual(new Redirected("/settings/privacy?accountError=rate_limited#delete-account"));
    expect(JSON.stringify(log.mock.calls)).not.toContain(password);
  });

  it("denied: a closed grown-up PIN gate sends the parent back to unlock it", async () => {
    deleteFamilyAccount.mockRejectedValue(new AccessDeniedError("grown_up_pin_required"));
    await expect(deleteAccountAction(form(ok))).rejects.toEqual(new Redirected("/settings/privacy?accountError=pin#delete-account"));
  });

  it("denied: signed out or in kid mode, it goes to sign-in", async () => {
    deleteFamilyAccount.mockRejectedValue(new AccessDeniedError("not_found"));
    await expect(deleteAccountAction(form(ok))).rejects.toEqual(new Redirected("/sign-in"));
  });

  it("cross-family: a refusal from the policy is a generic failure", async () => {
    deleteFamilyAccount.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(deleteAccountAction(form(ok))).rejects.toEqual(new Redirected("/settings/privacy?accountError=failed#delete-account"));
    expect(log).toHaveBeenCalledWith("warn", "privacy.account_delete_refused", { error: "AccessDeniedError", reason: "outside_family" });
  });

  it("a legal hold gives the generic message and logs no reason", async () => {
    deleteFamilyAccount.mockResolvedValue({ status: "held" });
    await expect(deleteAccountAction(form(ok))).rejects.toEqual(new Redirected("/settings/privacy?accountError=held#delete-account"));
    expect(log).toHaveBeenCalledWith("warn", "privacy.account_delete_held", {});
  });

  it("an unexpected failure is logged by class name only and shown as a generic failure", async () => {
    deleteFamilyAccount.mockRejectedValue(new TypeError(`D1 said ${password}`));
    await expect(deleteAccountAction(form(ok))).rejects.toEqual(new Redirected("/settings/privacy?accountError=failed#delete-account"));
    expect(log).toHaveBeenCalledWith("error", "privacy.account_delete_failed", { error: "TypeError" });
    expect(JSON.stringify(log.mock.calls)).not.toContain(password);
  });
});
