import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /admin/sign-in (SS-171). The page loads no
// staff or family data: it sends a signed-in staff member on to their
// account, and otherwise shows the form (or "not available" without a
// Turnstile site key). A parent or child session is no staff session.

const currentStaff = vi.fn();
const turnstileSiteKey = vi.fn();
vi.mock("@/lib/staff/session", () => ({ currentStaff: () => currentStaff() }));
vi.mock("@/lib/auth", () => ({ turnstileSiteKey: () => turnstileSiteKey() }));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
  useRouter: () => ({ replace: () => undefined, refresh: () => undefined }),
}));

const { default: StaffSignInPage } = await import("./page");

beforeEach(() => {
  currentStaff.mockReset();
  turnstileSiteKey.mockReset();
  turnstileSiteKey.mockResolvedValue("1x00000000000000000000AA");
});

describe("/admin/sign-in", () => {
  it("allowed: signed-in staff go straight to their account", async () => {
    currentStaff.mockResolvedValue({ kind: "admin", staffId: "staff-one" });
    await expect(StaffSignInPage()).rejects.toEqual(new Redirected("/admin/account"));
  });

  it("unauthenticated, parents, children and other families: no staff actor, so the sign-in form, with no data", async () => {
    currentStaff.mockResolvedValue(null);
    const json = JSON.stringify(await StaffSignInPage());
    expect(json).toContain("1x00000000000000000000AA");
    expect(json).not.toContain("fam-");
  });

  it("fails closed without a Turnstile site key", async () => {
    currentStaff.mockResolvedValue(null);
    turnstileSiteKey.mockResolvedValue(undefined);
    expect(JSON.stringify(await StaffSignInPage())).toContain("isn’t available");
  });
});
