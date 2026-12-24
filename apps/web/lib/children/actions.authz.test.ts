import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the child profile server action (SS-63). The actor
// and the family always come from the verified session; a family ID or any
// extra field in the form is ignored. Synthetic data only.

const currentParent = vi.fn();
const getBindings = vi.fn();
const createChildProfile = vi.fn();
const setChildAiLevel = vi.fn();
const log = vi.fn();
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: () => getBindings() }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  createChildProfile: (...args: unknown[]) => createChildProfile(...args),
  setChildAiLevel: (...args: unknown[]) => setChildAiLevel(...args),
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

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { createChildProfileAction, setChildAiLevelAction } = await import("./actions");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const db = { synthetic: true };

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const valid = { nickname: "Kid New", ageBand: "9-12", avatar: "avatar-owl", pin: "2468", pinConfirm: "2468", aiLevel: "full" };

beforeEach(() => {
  currentParent.mockReset();
  getBindings.mockReset();
  createChildProfile.mockReset();
  setChildAiLevel.mockReset();
  log.mockReset();
  getBindings.mockResolvedValue({ db, appEnv: "local" });
  createChildProfile.mockResolvedValue({ id: "child-new" });
});

describe("createChildProfileAction", () => {
  it("allowed: creates the profile in the session's family with only the minimal fields", async () => {
    currentParent.mockResolvedValue(parentA);
    await expect(createChildProfileAction(form(valid))).rejects.toEqual(new Redirected("/family/children?added=1"));
    expect(createChildProfile).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a", {
      nickname: "Kid New",
      ageBand: "9-12",
      avatar: "avatar-owl",
      pin: "2468",
      aiLevel: "full",
    });
  });

  it("cross-family: a family ID, email or birthday in the form is ignored", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    await expect(
      createChildProfileAction(form({ ...valid, familyId: "fam-a", email: "kid@example.test", birthday: "2019-01-01" })),
    ).rejects.toBeInstanceOf(Redirected);
    expect(createChildProfile.mock.calls[0]?.[1]).toBe("fam-c");
    expect(Object.keys(createChildProfile.mock.calls[0]?.[2] as object).sort()).toEqual(["ageBand", "aiLevel", "avatar", "nickname", "pin"]);
  });

  it("denied: no verified session, no profile", async () => {
    currentParent.mockResolvedValue(null);
    await expect(createChildProfileAction(form(valid))).rejects.toEqual(new Redirected("/sign-in"));
    expect(createChildProfile).not.toHaveBeenCalled();
  });

  it("denied: the server refuses before consent and says so", async () => {
    currentParent.mockResolvedValue(parentA);
    createChildProfile.mockRejectedValue(new AccessDeniedError("consent_required"));
    await expect(createChildProfileAction(form(valid))).rejects.toEqual(new Redirected("/family/children?error=vpc#add"));
  });

  it("denied: any other policy refusal is a generic failure", async () => {
    currentParent.mockResolvedValue(parentA);
    createChildProfile.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(createChildProfileAction(form(valid))).rejects.toEqual(new Redirected("/family/children?error=failed#add"));
  });

  it("denied: missing or bad fields never reach the data layer", async () => {
    currentParent.mockResolvedValue(parentA);
    const bad = [
      { ...valid, nickname: "" },
      { ...valid, ageBand: "13-15" },
      { ...valid, avatar: "https://example.test/photo.jpg" },
      { ...valid, pin: "12", pinConfirm: "12" },
      { ...valid, aiLevel: "" },
      { ...valid, aiLevel: "max" },
    ];
    for (const fields of bad) {
      await expect(createChildProfileAction(form(fields))).rejects.toEqual(new Redirected("/family/children?error=invalid#add"));
    }
    expect(createChildProfile).not.toHaveBeenCalled();
  });

  it("allowed: with no level picked, the child starts at Off in either age mode (SS-174)", async () => {
    currentParent.mockResolvedValue(parentA);
    createChildProfile.mockResolvedValue({ id: "child-new" });
    for (const ageBand of ["5-8", "9-12"]) {
      createChildProfile.mockClear();
      const noLevel = form({ ...valid, ageBand });
      noLevel.delete("aiLevel");
      await expect(createChildProfileAction(noLevel)).rejects.toEqual(new Redirected("/family/children?added=1"));
      expect((createChildProfile.mock.calls[0]?.[2] as { aiLevel: string }).aiLevel).toBe("off");
    }
  });

  it("ignores a default sent in the form: only an explicit pick or the server's default reaches the data layer", async () => {
    currentParent.mockResolvedValue(parentA);
    createChildProfile.mockResolvedValue({ id: "child-new" });
    const sneaky = form({ ...valid, defaultAiLevel: "full", defaults: "full" });
    sneaky.delete("aiLevel");
    await expect(createChildProfileAction(sneaky)).rejects.toEqual(new Redirected("/family/children?added=1"));
    expect((createChildProfile.mock.calls[0]?.[2] as { aiLevel: string }).aiLevel).toBe("off");
  });

  it("denied: the two PINs must match", async () => {
    currentParent.mockResolvedValue(parentA);
    await expect(createChildProfileAction(form({ ...valid, pinConfirm: "1357" }))).rejects.toEqual(new Redirected("/family/children?error=pin_mismatch#add"));
    expect(createChildProfile).not.toHaveBeenCalled();
  });

  it("maps a data-layer input refusal to the invalid message", async () => {
    currentParent.mockResolvedValue(parentA);
    createChildProfile.mockRejectedValue(new InvalidInputError("nickname"));
    await expect(createChildProfileAction(form(valid))).rejects.toEqual(new Redirected("/family/children?error=invalid#add"));
  });

  it("never logs the nickname or the PIN", async () => {
    currentParent.mockResolvedValue(parentA);
    createChildProfile.mockRejectedValue(new AccessDeniedError("consent_required"));
    await expect(createChildProfileAction(form(valid))).rejects.toBeInstanceOf(Redirected);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Kid New|2468/);
  });
});

describe("createChildProfileAction and the grown-up PIN (SS-65)", () => {
  it("denied: without the grown-up PIN, asks for it", async () => {
    currentParent.mockResolvedValue(parentA);
    createChildProfile.mockRejectedValue(new AccessDeniedError("grown_up_pin_required"));
    await expect(createChildProfileAction(form(valid))).rejects.toEqual(new Redirected("/family/children?error=pin#add"));
  });

  it("refuses a child PIN that is the grown-up PIN", async () => {
    currentParent.mockResolvedValue(parentA);
    createChildProfile.mockRejectedValue(new InvalidInputError("pinMatchesGrownUpPin"));
    await expect(createChildProfileAction(form(valid))).rejects.toEqual(new Redirected("/family/children?error=pin_conflict#add"));
  });
});

describe("setChildAiLevelAction (SS-65)", () => {
  it("allowed: changes one child's level, in the session's family", async () => {
    const withPin = { ...parentA, grownUpPinVerified: true };
    currentParent.mockResolvedValue(withPin);
    setChildAiLevel.mockResolvedValue({ id: "child-a", aiLevel: "light" });
    await expect(setChildAiLevelAction(form({ childProfileId: "child-a", aiLevel: "light" }))).rejects.toEqual(
      new Redirected("/family/children/child-a?aiSaved=1#ai"),
    );
    expect(setChildAiLevel).toHaveBeenCalledWith({ db, actor: withPin }, "child-a", "light");
  });

  it("denied: without the grown-up PIN, asks for it; no session goes to sign-in; bad levels never reach the data layer", async () => {
    currentParent.mockResolvedValue(parentA);
    setChildAiLevel.mockRejectedValue(new AccessDeniedError("grown_up_pin_required"));
    await expect(setChildAiLevelAction(form({ childProfileId: "child-a", aiLevel: "full" }))).rejects.toEqual(
      new Redirected("/family/children/child-a?aiError=pin#ai"),
    );
    setChildAiLevel.mockClear();
    await expect(setChildAiLevelAction(form({ childProfileId: "child-a", aiLevel: "max" }))).rejects.toEqual(
      new Redirected("/family/children/child-a?aiError=invalid#ai"),
    );
    await expect(setChildAiLevelAction(form({ childProfileId: "../../x", aiLevel: "max" }))).rejects.toEqual(new Redirected("/family/children"));
    expect(setChildAiLevel).not.toHaveBeenCalled();
    currentParent.mockResolvedValue(null);
    await expect(setChildAiLevelAction(form({ childProfileId: "child-a", aiLevel: "full" }))).rejects.toEqual(new Redirected("/sign-in"));
  });

  it("cross-family: another family's child is refused by the policy and shown as a generic error", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: true });
    setChildAiLevel.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(setChildAiLevelAction(form({ childProfileId: "child-a", aiLevel: "full", familyId: "fam-a" }))).rejects.toEqual(
      new Redirected("/family/children/child-a?aiError=failed#ai"),
    );
    expect(setChildAiLevel).toHaveBeenCalledWith({ db, actor: expect.objectContaining({ familyId: "fam-c" }) }, "child-a", "full");
  });
});
