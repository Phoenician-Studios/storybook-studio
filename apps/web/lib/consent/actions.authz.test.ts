import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the consent server actions (SS-61). The actor and
// the family always come from the verified session; a family ID in the form
// is ignored. The notice must be the current one, and the verifier is the
// environment's, never one the client picks. Synthetic data only.

const currentParent = vi.fn();
const getBindings = vi.fn();
const recordParentalConsent = vi.fn();
const revokeParentalConsent = vi.fn();
const setSeparateConsent = vi.fn();
const revalidatePath = vi.fn();
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: () => getBindings() }));
vi.mock("@/lib/log", () => ({ serverLog: { log: () => undefined }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  recordParentalConsent: (...args: unknown[]) => recordParentalConsent(...args),
  revokeParentalConsent: (...args: unknown[]) => revokeParentalConsent(...args),
  setSeparateConsent: (...args: unknown[]) => setSeparateConsent(...args),
}));

vi.mock("next/cache", () => ({ revalidatePath: (path: string) => revalidatePath(path) }));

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

const { AccessDeniedError, ConsentVerificationError } = await import("@storybook-studio/db/access");
const { directNotice } = await import("./notice");
const { localTestVerifier, vpcVerifierFor } = await import("./verifiers");
const { grantParentalConsent, revokeParentalConsentAction, saveSeparateConsentAction, setSeparateConsentAction } = await import("./actions");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const db = { synthetic: true };

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const validGrant = { noticeVersion: directNotice.version, confirmParent: "yes", vpc_local_test: "confirm", familyId: "fam-b" };

beforeEach(() => {
  currentParent.mockReset();
  getBindings.mockReset();
  recordParentalConsent.mockReset();
  revokeParentalConsent.mockReset();
  setSeparateConsent.mockReset();
  revalidatePath.mockReset();
  setSeparateConsent.mockResolvedValue({ vpc: null, granted: [] });
  getBindings.mockResolvedValue({ db, appEnv: "local" });
  recordParentalConsent.mockResolvedValue({ vpc: null, granted: [] });
  revokeParentalConsent.mockResolvedValue({ vpc: null, granted: [] });
});

describe("grantParentalConsent", () => {
  it("allowed: records consent for the session's family with the environment's verifier and the current notice", async () => {
    currentParent.mockResolvedValue(parentA);
    await expect(grantParentalConsent(form(validGrant))).rejects.toEqual(new Redirected("/family?consent=recorded"));
    expect(recordParentalConsent).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a", {
      verifier: localTestVerifier,
      submission: { vpc_local_test: "confirm" },
      noticeVersion: directNotice.version,
    });
  });

  it("cross-family: a family ID in the form is ignored; only the session's family is used", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    await expect(grantParentalConsent(form(validGrant))).rejects.toBeInstanceOf(Redirected);
    expect(recordParentalConsent.mock.calls[0]?.[1]).toBe("fam-c");
  });

  it("denied: no verified session, no consent", async () => {
    currentParent.mockResolvedValue(null);
    await expect(grantParentalConsent(form(validGrant))).rejects.toEqual(new Redirected("/sign-in"));
    expect(recordParentalConsent).not.toHaveBeenCalled();
  });

  it("denied: the parent must agree to the current notice", async () => {
    currentParent.mockResolvedValue(parentA);
    for (const fields of [
      { ...validGrant, confirmParent: "" },
      { ...validGrant, noticeVersion: "direct-notice-2026-12-draft" },
    ]) {
      await expect(grantParentalConsent(form(fields))).rejects.toEqual(new Redirected("/consent?error=notice"));
    }
    expect(recordParentalConsent).not.toHaveBeenCalled();
  });

  it("fails closed where no verification method is configured", async () => {
    currentParent.mockResolvedValue(parentA);
    for (const appEnv of ["dev", "production", "", "Staging", "unknown"]) {
      getBindings.mockResolvedValue({ db, appEnv });
      await expect(grantParentalConsent(form(validGrant))).rejects.toEqual(new Redirected("/consent?error=unavailable"));
    }
    expect(recordParentalConsent).not.toHaveBeenCalled();
  });

  it("allowed: the test stand-in works on staging, and still needs its own checkbox (SS-215)", async () => {
    currentParent.mockResolvedValue(parentA);
    getBindings.mockResolvedValue({ db, appEnv: "staging" });
    await expect(grantParentalConsent(form(validGrant))).rejects.toBeInstanceOf(Redirected);
    expect(recordParentalConsent).toHaveBeenCalledTimes(1);
    expect(vpcVerifierFor("staging")).toBe(localTestVerifier);
    expect(vpcVerifierFor("staging")?.method).toBe("local_test");
  });

  it("reports a failed verification without detail", async () => {
    currentParent.mockResolvedValue(parentA);
    recordParentalConsent.mockRejectedValue(new ConsentVerificationError());
    await expect(grantParentalConsent(form(validGrant))).rejects.toEqual(new Redirected("/consent?error=verify"));
  });

  it("maps a policy denial to a generic error", async () => {
    currentParent.mockResolvedValue(parentA);
    recordParentalConsent.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(grantParentalConsent(form(validGrant))).rejects.toEqual(new Redirected("/consent?error=failed"));
  });

  it("denied: without the grown-up PIN, asks for it (SS-65)", async () => {
    currentParent.mockResolvedValue(parentA);
    recordParentalConsent.mockRejectedValue(new AccessDeniedError("grown_up_pin_required"));
    await expect(grantParentalConsent(form(validGrant))).rejects.toEqual(new Redirected("/consent?error=pin"));
  });
});

describe("revokeParentalConsentAction", () => {
  it("allowed: revokes consent for the session's family", async () => {
    currentParent.mockResolvedValue(parentA);
    await expect(revokeParentalConsentAction(form({ confirmRevoke: "yes" }))).rejects.toEqual(
      new Redirected("/settings/consent?revoked=1"),
    );
    expect(revokeParentalConsent).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
  });

  it("cross-family: a family ID in the form is ignored", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    await expect(revokeParentalConsentAction(form({ confirmRevoke: "yes", familyId: "fam-a" }))).rejects.toBeInstanceOf(Redirected);
    expect(revokeParentalConsent).toHaveBeenCalledWith({ db, actor: expect.objectContaining({ familyId: "fam-c" }) }, "fam-c");
  });

  it("denied: no verified session, nothing revoked", async () => {
    currentParent.mockResolvedValue(null);
    await expect(revokeParentalConsentAction(form({ confirmRevoke: "yes" }))).rejects.toEqual(new Redirected("/sign-in"));
    expect(revokeParentalConsent).not.toHaveBeenCalled();
  });

  it("asks for confirmation first", async () => {
    currentParent.mockResolvedValue(parentA);
    await expect(revokeParentalConsentAction(form({}))).rejects.toEqual(new Redirected("/settings/consent?error=confirm"));
    expect(revokeParentalConsent).not.toHaveBeenCalled();
  });

  it("maps a policy denial to a generic error", async () => {
    currentParent.mockResolvedValue(parentA);
    revokeParentalConsent.mockRejectedValue(new AccessDeniedError("child_not_allowed"));
    await expect(revokeParentalConsentAction(form({ confirmRevoke: "yes" }))).rejects.toEqual(new Redirected("/settings/consent?error=failed"));
  });

  it("denied: without the grown-up PIN, asks for it (SS-65)", async () => {
    currentParent.mockResolvedValue(parentA);
    revokeParentalConsent.mockRejectedValue(new AccessDeniedError("grown_up_pin_required"));
    await expect(revokeParentalConsentAction(form({ confirmRevoke: "yes" }))).rejects.toEqual(new Redirected("/settings/consent?error=pin"));
  });
});

describe("localTestVerifier", () => {
  it("confirms only the exact local test field", async () => {
    const subject = { familyId: "fam-a", parentUserId: "parent-a" };
    expect(await localTestVerifier.verify({ vpc_local_test: "confirm" }, subject)).toEqual({ verified: true });
    expect(await localTestVerifier.verify({ vpc_local_test: "yes" }, subject)).toEqual({ verified: false });
    expect(await localTestVerifier.verify(null, subject)).toEqual({ verified: false });
  });
});

describe("setSeparateConsentAction (SS-62)", () => {
  it("allowed: turns one toggle on for the session's family, under the current notice", async () => {
    currentParent.mockResolvedValue(parentA);
    await expect(setSeparateConsentAction(form({ purpose: "narration", value: "on", familyId: "fam-b" }))).rejects.toEqual(
      new Redirected("/settings/consent?saved=1#privacy"),
    );
    expect(setSeparateConsent).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a", {
      purpose: "narration",
      granted: true,
      noticeVersion: directNotice.version,
    });
  });

  it("comes back to the privacy dashboard when the change was made there, and never to another URL (SS-66)", async () => {
    currentParent.mockResolvedValue(parentA);
    await expect(setSeparateConsentAction(form({ purpose: "narration", value: "off", returnTo: "/settings/privacy" }))).rejects.toEqual(
      new Redirected("/settings/privacy?saved=1#privacy"),
    );
    await expect(setSeparateConsentAction(form({ purpose: "narration", value: "off", returnTo: "https://example.test/x" }))).rejects.toEqual(
      new Redirected("/settings/consent?saved=1#privacy"),
    );
  });

  it("allowed: turns one toggle off", async () => {
    currentParent.mockResolvedValue(parentA);
    await expect(setSeparateConsentAction(form({ purpose: "analytics", value: "off" }))).rejects.toBeInstanceOf(Redirected);
    expect(setSeparateConsent.mock.calls[0]?.[2]).toMatchObject({ purpose: "analytics", granted: false });
  });

  it("cross-family: a family ID in the form is ignored", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    await expect(setSeparateConsentAction(form({ purpose: "gallery", value: "on", familyId: "fam-a" }))).rejects.toBeInstanceOf(Redirected);
    expect(setSeparateConsent.mock.calls[0]?.[1]).toBe("fam-c");
  });

  it("denied: no verified session, no change", async () => {
    currentParent.mockResolvedValue(null);
    await expect(setSeparateConsentAction(form({ purpose: "narration", value: "on" }))).rejects.toEqual(new Redirected("/sign-in"));
    expect(setSeparateConsent).not.toHaveBeenCalled();
  });

  it("refuses VPC, unknown purposes and bad values before reaching the data layer", async () => {
    currentParent.mockResolvedValue(parentA);
    const bad: Record<string, string>[] = [{ purpose: "vpc", value: "off" }, { purpose: "marketing", value: "on" }, { purpose: "narration", value: "yes" }, {}];
    for (const fields of bad) {
      await expect(setSeparateConsentAction(form(fields))).rejects.toEqual(new Redirected("/settings/consent?toggleError=invalid#privacy"));
    }
    expect(setSeparateConsent).not.toHaveBeenCalled();
  });

  it("maps a missing VPC and other policy denials to generic errors", async () => {
    currentParent.mockResolvedValue(parentA);
    setSeparateConsent.mockRejectedValueOnce(new AccessDeniedError("consent_required"));
    await expect(setSeparateConsentAction(form({ purpose: "narration", value: "on" }))).rejects.toEqual(
      new Redirected("/settings/consent?toggleError=vpc#privacy"),
    );
    setSeparateConsent.mockRejectedValueOnce(new AccessDeniedError("outside_family"));
    await expect(setSeparateConsentAction(form({ purpose: "narration", value: "on" }))).rejects.toEqual(
      new Redirected("/settings/consent?toggleError=failed#privacy"),
    );
    setSeparateConsent.mockRejectedValueOnce(new AccessDeniedError("grown_up_pin_required"));
    await expect(setSeparateConsentAction(form({ purpose: "narration", value: "off" }))).rejects.toEqual(
      new Redirected("/settings/consent?toggleError=pin#privacy"),
    );
  });
});

describe("saveSeparateConsentAction (SS-242)", () => {
  const change = { purpose: "narration", value: "on", returnTo: "/settings/privacy" } as const;

  it("allowed: saves for the session's family, whatever family the browser names, and renders the page again", async () => {
    currentParent.mockResolvedValue(parentA);
    const forged = { ...change, familyId: "fam-b" };
    await expect(saveSeparateConsentAction(forged)).resolves.toBe("saved");
    expect(setSeparateConsent).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a", {
      purpose: "narration",
      granted: true,
      noticeVersion: directNotice.version,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/settings/privacy");
  });

  it("denied: no verified session, no change", async () => {
    currentParent.mockResolvedValue(null);
    await expect(saveSeparateConsentAction(change)).resolves.toBe("signed_out");
    expect(setSeparateConsent).not.toHaveBeenCalled();
  });

  it("denied: policy refusals are named, and the page is rendered again with what is saved", async () => {
    currentParent.mockResolvedValue(parentA);
    for (const [reason, outcome] of [
      ["consent_required", "vpc"],
      ["grown_up_pin_required", "pin"],
      ["outside_family", "failed"],
    ] as const) {
      revalidatePath.mockReset();
      setSeparateConsent.mockRejectedValueOnce(new AccessDeniedError(reason));
      await expect(saveSeparateConsentAction(change)).resolves.toBe(outcome);
      expect(revalidatePath).toHaveBeenCalledWith("/settings/privacy");
    }
  });

  it("refuses bad input before the data layer, and never renders a path from the browser", async () => {
    currentParent.mockResolvedValue(parentA);
    for (const bad of [null, "narration", {}, { ...change, purpose: "vpc" }, { ...change, value: "yes" }]) {
      await expect(saveSeparateConsentAction(bad as never)).resolves.toBe("invalid");
    }
    expect(setSeparateConsent).not.toHaveBeenCalled();
    await saveSeparateConsentAction({ ...change, returnTo: "/admin" } as never);
    expect(revalidatePath).toHaveBeenLastCalledWith("/settings/consent");
  });
});
