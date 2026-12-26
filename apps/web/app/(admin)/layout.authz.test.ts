import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for the (admin) layout (SS-110): only a verified
// staff session gets into the admin surface; everyone else gets a plain 404.
// currentStaff (SS-171) builds the staff actor only from a staff session; a
// parent or kid-mode session is null there (tested with getStaffActor in
// packages/db). Synthetic data only.

const currentStaff = vi.fn();
vi.mock("@/lib/staff/session", () => ({ currentStaff: () => currentStaff() }));

class NotFound extends Error {}
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new NotFound("not found");
  },
}));

const { default: AdminLayout } = await import("./layout");

beforeEach(() => currentStaff.mockReset());

const staff = { kind: "admin", staffId: "staff-1" } as const;

describe("(admin) layout", () => {
  it("allowed: renders the admin surface for a staff session", async () => {
    currentStaff.mockResolvedValue(staff);
    const element = await AdminLayout({ children: "queue" });
    expect(element.props.children[0]).toBe("queue");
    expect(element.props["data-route-group"]).toBe("admin");
  });

  it("denied: no staff session (unauthenticated, a parent, a child in kid mode, another family) is a 404", async () => {
    currentStaff.mockResolvedValue(null);
    await expect(AdminLayout({ children: "queue" })).rejects.toBeInstanceOf(NotFound);
  });

  it("cross-family: the layout passes no family data down; each page asks the policy layer", async () => {
    currentStaff.mockResolvedValue(staff);
    const element = await AdminLayout({ children: "page" });
    expect(JSON.stringify(element.props)).not.toContain("fam-");
  });
});
