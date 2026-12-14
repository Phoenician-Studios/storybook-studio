import { describe, expect, it, vi } from "vitest";

// The staff-actor seam (SS-110). Until staff sign-in lands (SS-171) there is
// no staff session, so currentStaff is null for every request, whatever the
// request carries: a signed-in parent, kid mode, or a cookie or header that
// claims to be staff. Every admin page then answers 404 (see the layout and
// page tests). Synthetic data only.

const currentParent = vi.fn();
const currentKidMode = vi.fn();
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent(), currentKidMode: () => currentKidMode() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "staff-session-synthetic" }) }),
  headers: async () => new Headers({ "x-staff-id": "staff-1", "cf-access-authenticated-user-email": "someone@example.test" }),
}));

const { currentStaff } = await import("./session");

describe("currentStaff", () => {
  it("is null with no session at all", async () => {
    await expect(currentStaff()).resolves.toBeNull();
  });

  it("is null for a signed-in parent (with the grown-up PIN) and in kid mode: a parent is never staff", async () => {
    currentParent.mockResolvedValue({ kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: true });
    currentKidMode.mockResolvedValue({ state: "kid_mode", child: { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } });
    await expect(currentStaff()).resolves.toBeNull();
  });

  it("ignores anything the request carries until SS-171 builds the staff session", async () => {
    await expect(currentStaff()).resolves.toBeNull();
    expect(currentParent).not.toHaveBeenCalled();
  });
});
