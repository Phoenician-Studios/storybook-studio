import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the kid-mode server actions (SS-64). Every action
// works from this request's parent session cookie, never from an ID in the
// form beyond which child is signing in; the session, policy (own family,
// VPC) and rate limit are checked in @storybook-studio/db/access and tested
// there against a local D1 (packages/db/test/access/kidMode.authz.test.ts).
// Synthetic data only.

const getParentAuth = vi.fn();
const startKidMode = vi.fn();
const signInChild = vi.fn();
const endChildSession = vi.fn();
const log = vi.fn();
const requestHeaders = new Headers({ cookie: "storybook-local.session_token=synthetic" });
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("@/lib/auth", () => ({ getParentAuth: () => getParentAuth() }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  startKidMode: (...args: unknown[]) => startKidMode(...args),
  signInChild: (...args: unknown[]) => signInChild(...args),
  endChildSession: (...args: unknown[]) => endChildSession(...args),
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
const { signInChildAction, startKidModeAction, switchChildAction } = await import("./actions");

const auth = { synthetic: "auth" };
const db = { synthetic: "db" };

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

beforeEach(() => {
  for (const fn of [getParentAuth, startKidMode, signInChild, endChildSession, log]) fn.mockReset();
  getParentAuth.mockResolvedValue({ auth, db });
});

describe("startKidModeAction", () => {
  it("allowed: locks this session and opens the picker", async () => {
    startKidMode.mockResolvedValue(true);
    await expect(startKidModeAction()).rejects.toEqual(new Redirected("/kids"));
    expect(startKidMode).toHaveBeenCalledWith(auth, db, requestHeaders);
  });

  it("denied: no verified parent session goes to sign-in", async () => {
    startKidMode.mockResolvedValue(false);
    await expect(startKidModeAction()).rejects.toEqual(new Redirected("/sign-in"));
  });

  it("cross-family: uses only this request's cookie", async () => {
    startKidMode.mockResolvedValue(true);
    await expect(startKidModeAction()).rejects.toBeInstanceOf(Redirected);
    expect(startKidMode.mock.calls[0]?.[2]).toBe(requestHeaders);
  });
});

describe("signInChildAction", () => {
  it("allowed: the right pictures sign the child in", async () => {
    signInChild.mockResolvedValue("signed_in");
    await expect(signInChildAction(form({ childProfileId: "child-a", pin: "2468" }))).rejects.toEqual(new Redirected("/kids/home"));
    expect(signInChild).toHaveBeenCalledWith(auth, db, requestHeaders, "child-a", "2468");
  });

  it("denied: wrong pictures, too many tries, or a bad form go back to the picker with a kid message", async () => {
    signInChild.mockResolvedValueOnce("wrong_pin").mockResolvedValueOnce("rate_limited");
    await expect(signInChildAction(form({ childProfileId: "child-a", pin: "1111" }))).rejects.toEqual(new Redirected("/kids?child=child-a&error=wrong_pin"));
    await expect(signInChildAction(form({ childProfileId: "child-a", pin: "1111" }))).rejects.toEqual(new Redirected("/kids?child=child-a&error=rate_limited"));
    for (const pin of ["12", "abcd", "123456"]) {
      await expect(signInChildAction(form({ childProfileId: "child-a", pin }))).rejects.toEqual(new Redirected("/kids?child=child-a&error=invalid"));
    }
    expect(signInChild).toHaveBeenCalledTimes(2);
  });

  it("denied: without a parent session in kid mode, back to /kids", async () => {
    signInChild.mockRejectedValue(new AccessDeniedError("not_found"));
    await expect(signInChildAction(form({ childProfileId: "child-a", pin: "2468" }))).rejects.toEqual(new Redirected("/kids"));
  });

  it("cross-family: another family's child is refused with a generic message, and a family ID in the form is ignored", async () => {
    signInChild.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(signInChildAction(form({ childProfileId: "child-b", pin: "2468", familyId: "fam-b" }))).rejects.toEqual(
      new Redirected("/kids?child=child-b&error=failed"),
    );
    expect(signInChild.mock.calls[0]).toHaveLength(5);
  });

  it("never logs the PIN", async () => {
    signInChild.mockRejectedValue(new AccessDeniedError("consent_required"));
    await expect(signInChildAction(form({ childProfileId: "child-a", pin: "2468" }))).rejects.toBeInstanceOf(Redirected);
    signInChild.mockRejectedValue(new Error("boom"));
    await expect(signInChildAction(form({ childProfileId: "child-a", pin: "2468" }))).rejects.toBeInstanceOf(Redirected);
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain("2468");
  });
});

describe("switchChildAction", () => {
  it("allowed: signs the child out to the picker", async () => {
    endChildSession.mockResolvedValue(true);
    await expect(switchChildAction()).rejects.toEqual(new Redirected("/kids"));
    expect(endChildSession).toHaveBeenCalledWith(auth, db, requestHeaders);
  });

  it("denied: with nothing to end it still lands on /kids, which checks the session itself", async () => {
    endChildSession.mockResolvedValue(false);
    await expect(switchChildAction()).rejects.toEqual(new Redirected("/kids"));
  });

  it("cross-family: uses only this request's cookie", async () => {
    endChildSession.mockResolvedValue(true);
    await expect(switchChildAction()).rejects.toBeInstanceOf(Redirected);
    expect(endChildSession.mock.calls[0]?.[2]).toBe(requestHeaders);
  });
});
