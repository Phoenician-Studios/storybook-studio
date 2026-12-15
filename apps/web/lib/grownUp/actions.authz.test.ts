import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the grown-up PIN server actions (SS-65). Every
// action works from this request's parent session cookie, never from an ID
// in the form: the form carries only the PIN (and the password when setting
// it) and where to go back to, which must be one of `gatedPaths`. The
// session, policy and rate limit are checked in @storybook-studio/db/access
// and tested there against a local D1
// (packages/db/test/access/grownUpPin.authz.test.ts). No PIN or password is
// ever logged. Synthetic data only.

const getParentAuth = vi.fn();
const setGrownUpPin = vi.fn();
const unlockGrownUpGate = vi.fn();
const lockGrownUpGate = vi.fn();
const exitKidMode = vi.fn();
const log = vi.fn();
const requestHeaders = new Headers({ cookie: "storybook-local.session_token=synthetic" });
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("@/lib/auth", () => ({ getParentAuth: () => getParentAuth() }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  setGrownUpPin: (...args: unknown[]) => setGrownUpPin(...args),
  unlockGrownUpGate: (...args: unknown[]) => unlockGrownUpGate(...args),
  lockGrownUpGate: (...args: unknown[]) => lockGrownUpGate(...args),
  exitKidMode: (...args: unknown[]) => exitKidMode(...args),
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
const { exitKidModeAction, lockGrownUpAction, setGrownUpPinAction, unlockGrownUpAction } = await import("./actions");

const auth = { synthetic: "auth" };
const db = { synthetic: "db" };
const password = "synthetic-password-1234";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

function expectNothingSecretLogged() {
  const logged = JSON.stringify(log.mock.calls);
  expect(logged).not.toContain("3917");
  expect(logged).not.toContain(password);
}

beforeEach(() => {
  for (const fn of [getParentAuth, setGrownUpPin, unlockGrownUpGate, lockGrownUpGate, exitKidMode, log]) fn.mockReset();
  getParentAuth.mockResolvedValue({ auth, db });
});

describe("setGrownUpPinAction", () => {
  it("allowed: saves with the password and goes back to the gated screen", async () => {
    setGrownUpPin.mockResolvedValue("saved");
    await expect(setGrownUpPinAction(form({ password, pin: "3917", pinConfirm: "3917", next: "/consent" }))).rejects.toEqual(new Redirected("/consent"));
    expect(setGrownUpPin).toHaveBeenCalledWith(auth, db, requestHeaders, { password, pin: "3917" });
    await expect(setGrownUpPinAction(form({ password, pin: "3917", pinConfirm: "3917", next: "/settings/grown-up-pin" }))).rejects.toEqual(
      new Redirected("/settings/grown-up-pin?saved=1"),
    );
  });

  it("denied: a wrong password, a weak or child's PIN, a mismatch or a bad form go back with a message", async () => {
    for (const outcome of ["wrong_password", "rate_limited", "weak_pin", "matches_child_pin"]) {
      setGrownUpPin.mockResolvedValue(outcome);
      await expect(setGrownUpPinAction(form({ password, pin: "3917", pinConfirm: "3917" }))).rejects.toEqual(
        new Redirected(`/settings/grown-up-pin?error=${outcome}&next=%2Ffamily`),
      );
    }
    setGrownUpPin.mockClear();
    await expect(setGrownUpPinAction(form({ password, pin: "3917", pinConfirm: "3918" }))).rejects.toEqual(
      new Redirected("/settings/grown-up-pin?error=mismatch&next=%2Ffamily"),
    );
    await expect(setGrownUpPinAction(form({ pin: "3917", pinConfirm: "3917" }))).rejects.toEqual(
      new Redirected("/settings/grown-up-pin?error=invalid&next=%2Ffamily"),
    );
    expect(setGrownUpPin).not.toHaveBeenCalled();
    expectNothingSecretLogged();
  });

  it("denied: no session (or kid mode) goes to sign-in; `next` can't leave the app", async () => {
    setGrownUpPin.mockRejectedValue(new AccessDeniedError("not_found"));
    await expect(setGrownUpPinAction(form({ password, pin: "3917", pinConfirm: "3917" }))).rejects.toEqual(new Redirected("/sign-in"));
    setGrownUpPin.mockResolvedValue("saved");
    await expect(setGrownUpPinAction(form({ password, pin: "3917", pinConfirm: "3917", next: "https://evil.example.test" }))).rejects.toEqual(
      new Redirected("/family"),
    );
    expectNothingSecretLogged();
  });

  it("cross-family: uses only this request's cookie; a family or user ID in the form is ignored", async () => {
    setGrownUpPin.mockResolvedValue("saved");
    await expect(setGrownUpPinAction(form({ password, pin: "3917", pinConfirm: "3917", familyId: "fam-b", parentUserId: "parent-b" }))).rejects.toBeInstanceOf(Redirected);
    expect(setGrownUpPin).toHaveBeenCalledWith(auth, db, requestHeaders, { password, pin: "3917" });
  });
});

describe("unlockGrownUpAction", () => {
  it("allowed: the right PIN opens the gate and returns to the gated screen", async () => {
    unlockGrownUpGate.mockResolvedValue("unlocked");
    await expect(unlockGrownUpAction(form({ pin: "3917", next: "/settings/consent" }))).rejects.toEqual(new Redirected("/settings/consent"));
    expect(unlockGrownUpGate).toHaveBeenCalledWith(auth, db, requestHeaders, "3917");
  });

  it("denied: a wrong PIN or a lockout goes back with the reason; no PIN yet goes to set one", async () => {
    unlockGrownUpGate.mockResolvedValue("wrong_pin");
    await expect(unlockGrownUpAction(form({ pin: "3917", next: "/consent" }))).rejects.toEqual(new Redirected("/consent?pinError=wrong_pin"));
    unlockGrownUpGate.mockResolvedValue("locked");
    await expect(unlockGrownUpAction(form({ pin: "3917", next: "/family/children" }))).rejects.toEqual(
      new Redirected("/family/children?pinError=locked"),
    );
    unlockGrownUpGate.mockResolvedValue("no_pin");
    await expect(unlockGrownUpAction(form({ pin: "3917", next: "/consent" }))).rejects.toEqual(new Redirected("/settings/grown-up-pin?next=%2Fconsent"));
    await expect(unlockGrownUpAction(form({ pin: "39", next: "/consent" }))).rejects.toEqual(new Redirected("/consent?pinError=invalid"));
    unlockGrownUpGate.mockRejectedValue(new AccessDeniedError("not_found"));
    await expect(unlockGrownUpAction(form({ pin: "3917" }))).rejects.toEqual(new Redirected("/sign-in"));
    expectNothingSecretLogged();
  });

  // Regression (Codex review on PR #67): unlocking dropped the print format being checked.
  it("returns to a book's print checks for the format being checked, with a reason after its query", async () => {
    unlockGrownUpGate.mockResolvedValue("unlocked");
    await expect(unlockGrownUpAction(form({ pin: "3917", next: "/books/book-a/preview?trim=softcover_8x8" }))).rejects.toEqual(
      new Redirected("/books/book-a/preview?trim=softcover_8x8"),
    );
    unlockGrownUpGate.mockResolvedValue("wrong_pin");
    await expect(unlockGrownUpAction(form({ pin: "3917", next: "/books/book-a/preview?trim=softcover_8x8" }))).rejects.toEqual(
      new Redirected("/books/book-a/preview?trim=softcover_8x8&pinError=wrong_pin"),
    );
    // Any other query is refused.
    unlockGrownUpGate.mockResolvedValue("unlocked");
    await expect(unlockGrownUpAction(form({ pin: "3917", next: "/books/book-a/preview?trim=poster" }))).rejects.toEqual(new Redirected("/family"));
  });

  it("cross-family: uses only this request's cookie, and `next` stays inside the app", async () => {
    unlockGrownUpGate.mockResolvedValue("unlocked");
    await expect(unlockGrownUpAction(form({ pin: "3917", next: "//evil.example.test" }))).rejects.toEqual(new Redirected("/family"));
    expect(unlockGrownUpGate.mock.calls[0]?.[2]).toBe(requestHeaders);
  });
});

describe("lockGrownUpAction", () => {
  it("allowed: closes the gate on this session", async () => {
    lockGrownUpGate.mockResolvedValue(true);
    await expect(lockGrownUpAction()).rejects.toEqual(new Redirected("/family?locked=1"));
    expect(lockGrownUpGate).toHaveBeenCalledWith(auth, db, requestHeaders);
  });

  it("denied: a failure is logged without details and still leaves the page", async () => {
    lockGrownUpGate.mockRejectedValue(new Error("boom"));
    await expect(lockGrownUpAction()).rejects.toBeInstanceOf(Redirected);
    expect(log).toHaveBeenCalledWith("warn", "grown_up_gate.lock_failed", { error: "Error" });
  });

  it("cross-family: only this request's session", async () => {
    lockGrownUpGate.mockResolvedValue(true);
    await expect(lockGrownUpAction()).rejects.toBeInstanceOf(Redirected);
    expect(lockGrownUpGate.mock.calls[0]?.[2]).toBe(requestHeaders);
  });
});

describe("exitKidModeAction", () => {
  it("allowed: the grown-up PIN leaves kid mode for the family page", async () => {
    exitKidMode.mockResolvedValue("exited");
    await expect(exitKidModeAction(form({ pin: "3917" }))).rejects.toEqual(new Redirected("/family"));
    expect(exitKidMode).toHaveBeenCalledWith(auth, db, requestHeaders, "3917");
  });

  it("denied: a wrong PIN, a lockout or no PIN stay in kid mode; no kid-mode session goes to the picker", async () => {
    for (const outcome of ["wrong_pin", "locked", "no_pin"]) {
      exitKidMode.mockResolvedValue(outcome);
      await expect(exitKidModeAction(form({ pin: "3917" }))).rejects.toEqual(new Redirected(`/kids/grown-up?error=${outcome}`));
    }
    await expect(exitKidModeAction(form({ pin: "abcd" }))).rejects.toEqual(new Redirected("/kids/grown-up?error=invalid"));
    exitKidMode.mockRejectedValue(new AccessDeniedError("not_found"));
    await expect(exitKidModeAction(form({ pin: "3917" }))).rejects.toEqual(new Redirected("/kids"));
    expectNothingSecretLogged();
  });

  it("cross-family: uses only this request's cookie, never an ID from the form", async () => {
    exitKidMode.mockResolvedValue("exited");
    await expect(exitKidModeAction(form({ pin: "3917", parentUserId: "parent-b" }))).rejects.toEqual(new Redirected("/family"));
    expect(exitKidMode).toHaveBeenCalledWith(auth, db, requestHeaders, "3917");
  });
});
