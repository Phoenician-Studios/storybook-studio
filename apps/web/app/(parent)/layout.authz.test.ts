import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for the (parent) layout (SS-60): only a signed-in
// parent with a verified email gets into the parent area. Which family a
// session belongs to is resolved in @storybook-studio/db/access from the
// database row, and tested there against a local D1 with cross-family cases
// (packages/db/test/access/auth.authz.test.ts). Synthetic data only.

const currentParent = vi.fn();
const currentKidMode = vi.fn();
const currentStaffView = vi.fn();
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent(), currentKidMode: () => currentKidMode() }));
vi.mock("@/lib/staffView/session", () => ({ currentStaffView: () => currentStaffView() }));
vi.mock("@/components/parent/ParentHeader", () => ({ ParentHeader: () => null }));
vi.mock("@/components/navigation/BookNav", () => ({ BookNav: () => null }));
vi.mock("@/components/staffView/StaffViewBanner", () => ({ MaybeStaffViewBanner: () => null }));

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

const { default: ParentLayout } = await import("./layout");

beforeEach(() => {
  currentParent.mockReset();
  currentKidMode.mockReset();
  currentKidMode.mockResolvedValue({ state: "signed_out" });
  currentStaffView.mockReset();
  currentStaffView.mockResolvedValue(null);
});

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const parentB = { kind: "parent", parentUserId: "parent-b", familyId: "fam-b", grownUpPinVerified: false } as const;

describe("(parent) layout", () => {
  it("allowed: renders the parent area for a verified parent", async () => {
    currentParent.mockResolvedValue(parentA);
    const element = await ParentLayout({ children: "family content" });
    expect(element.props.children).toContain("family content");
  });

  it("denied: sends anyone without a verified session to sign-in", async () => {
    currentParent.mockResolvedValue(null);
    await expect(ParentLayout({ children: "family content" })).rejects.toEqual(new Redirected("/sign-in"));
  });

  it("denied: a device in kid mode (SS-64) has no parent actor and goes back to kid sign-in, child signed in or not", async () => {
    currentParent.mockResolvedValue(null);
    for (const child of [null, { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" }]) {
      currentKidMode.mockResolvedValue({ state: "kid_mode", child });
      await expect(ParentLayout({ children: "family content" })).rejects.toEqual(new Redirected("/kids"));
    }
  });

  it("cross-family: the layout passes no family data down; each page asks the policy layer with its own actor", async () => {
    currentParent.mockResolvedValue(parentB);
    const element = await ParentLayout({ children: "page" });
    expect(element.props["data-route-group"]).toBe("parent");
    expect(Object.keys(element.props).sort()).toEqual(["children", "data-route-group"]);
    expect(JSON.stringify(element.props.children)).not.toContain("fam-");
  });

  // SS-190: a staff member's god view shows the viewed parent under the banner, with no session keep-alive.
  it("allowed: a staff view of the parent renders the area with the banner and no session keep-alive", async () => {
    const view = { viewing: "parent", staffHandle: "staff-1" };
    currentParent.mockResolvedValue({ ...parentA, staffView: { staffId: "staff-1", viewId: "view-1" } });
    currentStaffView.mockResolvedValue(view);
    const element = await ParentLayout({ children: "family content" });
    const [banner, keepAlive] = element.props.children as [{ props: { view: unknown } }, unknown];
    expect(banner.props.view).toBe(view);
    expect(keepAlive).toBeNull();
  });
});
