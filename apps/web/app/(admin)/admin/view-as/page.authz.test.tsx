import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /admin/view-as (SS-190), where staff start the
// god view. Only a staff session sees it; everyone else gets a 404 before any
// lookup. The lookup itself is `staffView.start` (staff only), tested against
// a local D1 in packages/db/test/access/staffView.authz.test.ts. Synthetic data only.

const currentStaff = vi.fn();
const currentStaffView = vi.fn();
const findStaffViewTarget = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/staff/session", () => ({ currentStaff: () => currentStaff() }));
vi.mock("@/lib/staffView/session", () => ({ currentStaffView: () => currentStaffView() }));
vi.mock("@/lib/staffView/actions", () => ({ endStaffViewAction: vi.fn(), findStaffViewTargetAction: vi.fn(), startStaffViewAction: vi.fn() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  findStaffViewTarget: (...args: unknown[]) => findStaffViewTarget(...args),
}));

class NotFound extends Error {}
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new NotFound("not found");
  },
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { default: Page } = await import("./page");

const staff = { kind: "admin", staffId: "staff-1" } as const;
const props = (p: { parent?: string; error?: string; ended?: string } = {}) => ({ searchParams: Promise.resolve(p) });
const target = {
  parentUserId: "parent-a",
  familyId: "fam-a",
  emailVerified: true,
  hasVpc: true,
  children: [{ childProfileId: "child-a", nickname: "Kid A", ageBand: "5-8" }],
};

beforeEach(() => {
  currentStaff.mockReset();
  currentStaffView.mockReset();
  currentStaffView.mockResolvedValue(null);
  findStaffViewTarget.mockReset();
});

describe("/admin/view-as", () => {
  it("allowed: staff see the lookup, and a found parent with a choice of parent or child and a required reason", async () => {
    currentStaff.mockResolvedValue(staff);
    findStaffViewTarget.mockResolvedValue(target);
    const html = renderToStaticMarkup(await Page(props({ parent: "parent-a" })));
    expect(findStaffViewTarget).toHaveBeenCalledWith({ db, actor: staff }, { parentUserId: "parent-a" });
    expect(html).toContain("Kid A (5-8): kid screens");
    expect(html).toMatch(/<textarea[^>]*name="reason"[^>]*required/);
    expect(html).toContain("view only");
  });

  it("denied: no staff session is a 404 before any lookup", async () => {
    currentStaff.mockResolvedValue(null);
    await expect(Page(props({ parent: "parent-a" }))).rejects.toBeInstanceOf(NotFound);
    expect(findStaffViewTarget).not.toHaveBeenCalled();
  });

  it("cross-family: an unknown or refused parent shows the same message, with no form", async () => {
    currentStaff.mockResolvedValue(staff);
    findStaffViewTarget.mockRejectedValue(new AccessDeniedError("not_found"));
    const html = renderToStaticMarkup(await Page(props({ parent: "parent-x" })));
    expect(html).toContain("No parent account matches that email.");
    expect(html).not.toContain('name="reason"');
  });

  it("no kid screens without consent, nothing to view before email verification, and an open view can be exited", async () => {
    currentStaff.mockResolvedValue(staff);
    currentStaffView.mockResolvedValue({ viewing: "parent" });
    findStaffViewTarget.mockResolvedValue({ ...target, hasVpc: false });
    const html = renderToStaticMarkup(await Page(props({ parent: "parent-a" })));
    expect(html).toMatch(/disabled="" name="viewAs" value="child-a"/);
    expect(html).toContain("Exit staff view");
    findStaffViewTarget.mockResolvedValue({ ...target, emailVerified: false });
    expect(renderToStaticMarkup(await Page(props({ parent: "parent-a" })))).not.toContain('name="reason"');
  });
});
