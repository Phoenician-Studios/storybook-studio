import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /kids/home (SS-64): only a child signed in
// under this device's parent session gets here, and the profile is read
// through the policy layer as that child (a child reads only their own
// profile; tested against a local D1 in packages/db). Synthetic data only.

const currentChild = vi.fn();
const getChildProfile = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getChildProfile: (...args: unknown[]) => getChildProfile(...args),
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
const { default: Page } = await import("./page");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;

beforeEach(() => {
  currentChild.mockReset();
  getChildProfile.mockReset();
});

describe("/kids/home", () => {
  it("allowed: greets the signed-in child, read as that child", async () => {
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockResolvedValue({ id: "child-a", familyId: "fam-a", nickname: "Kid Aye", ageBand: "5-8", avatar: "avatar-fox", aiLevel: "off" });
    const html = renderToStaticMarkup(await Page());
    expect(getChildProfile).toHaveBeenCalledWith({ db, actor: childA }, "child-a");
    expect(html).toContain("Hi Kid Aye!");
    expect(html).toContain("All done");
    // No way into the parent area from here.
    expect(html).not.toMatch(/href="\/(family|settings|consent)/);
  });

  it("denied: no signed-in child goes back to kid sign-in", async () => {
    currentChild.mockResolvedValue(null);
    await expect(Page()).rejects.toEqual(new Redirected("/kids"));
    expect(getChildProfile).not.toHaveBeenCalled();
  });

  it("cross-family: a policy refusal shows no profile, only the way out", async () => {
    currentChild.mockResolvedValue({ ...childA, familyId: "fam-b" });
    getChildProfile.mockRejectedValue(new AccessDeniedError("outside_family"));
    const html = renderToStaticMarkup(await Page());
    expect(html).not.toContain("Kid Aye");
    expect(html).toContain("All done");
  });

  it("denied: consent withdrawn mid-session never traps the device", async () => {
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockRejectedValue(new AccessDeniedError("consent_required"));
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain("Ask a grown-up to help");
    expect(html).toContain("All done");
  });

  it("other errors are not swallowed", async () => {
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockRejectedValue(new Error("boom"));
    await expect(Page()).rejects.toThrow("boom");
  });
});
