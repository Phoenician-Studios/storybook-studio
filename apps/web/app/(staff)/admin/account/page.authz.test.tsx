import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /admin/account (SS-171): only a verified staff
// session gets in. The session layer (packages/db getStaffSession) builds the
// staff view from the staff cookie and tables only, so a parent, a child in
// kid mode or another family's parent never has one; that is tested end to
// end on a local D1 (packages/db/test/access/staffAuth.authz.test.ts).

const currentStaffSession = vi.fn();
vi.mock("@/lib/staff/session", () => ({ currentStaffSession: () => currentStaffSession() }));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
class NotFound extends Error {}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
  notFound: () => {
    throw new NotFound("not found");
  },
  useRouter: () => ({ replace: () => undefined, refresh: () => undefined }),
}));

const { default: StaffAccountPage } = await import("./page");

beforeEach(() => {
  currentStaffSession.mockReset();
});

const staff = { actor: { kind: "admin", staffId: "staff-one" }, handle: "staff-one", role: "admin", expiresAt: new Date("2026-12-15T05:00:00Z") } as const;

describe("/admin/account", () => {
  it("allowed: a verified staff member sees their handle and session end", async () => {
    currentStaffSession.mockResolvedValue(staff);
    const json = JSON.stringify(await StaffAccountPage());
    expect(json).toContain("staff-one");
    expect(json).toContain("2026-12-15 05:00");
  });

  it("denied: unauthenticated callers, parents, children and other families have no staff session and go to staff sign-in", async () => {
    currentStaffSession.mockResolvedValue(null);
    await expect(StaffAccountPage()).rejects.toEqual(new Redirected("/admin/sign-in"));
  });

  it("denied: the policy refuses any actor that isn't staff, even if the session layer were wrong", async () => {
    for (const actor of [
      { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: true },
      { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" },
      { kind: "parent", parentUserId: "parent-b", familyId: "fam-b", grownUpPinVerified: false },
      { kind: "system", job: "retention" },
    ]) {
      currentStaffSession.mockResolvedValue({ ...staff, actor });
      await expect(StaffAccountPage()).rejects.toBeInstanceOf(NotFound);
    }
  });
});
