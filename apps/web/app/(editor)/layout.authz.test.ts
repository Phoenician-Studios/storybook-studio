import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for the (editor) layout. It loads no family data: each
// page checks the session and the policy layer. Its only server read is the
// god view (SS-190), so a staff member viewing these screens sees the banner
// with Exit; nobody else sees anything new. Synthetic data only.

const currentStaffView = vi.fn();
vi.mock("@/lib/staffView/session", () => ({ currentStaffView: () => currentStaffView() }));
vi.mock("@/components/staffView/StaffViewBanner", () => ({ MaybeStaffViewBanner: () => null }));
vi.mock("@fontsource/fredoka/500.css", () => ({}));
vi.mock("@fontsource/fredoka/600.css", () => ({}));
vi.mock("@fontsource/atkinson-hyperlegible/400.css", () => ({}));
vi.mock("@fontsource/atkinson-hyperlegible/700.css", () => ({}));

const { default: Layout } = await import("./layout");

beforeEach(() => {
  currentStaffView.mockReset();
});

const bannerOf = (element: { props: { children: unknown[] } }) => (element.props.children[0] as { props: { view: unknown } }).props.view;

describe("(editor) layout", () => {
  it("allowed: a staff view gets the banner", async () => {
    const view = { viewing: "child", childNickname: "Kid A", staffHandle: "staff-1" };
    currentStaffView.mockResolvedValue(view);
    const element = await Layout({ children: "screen" });
    expect(element.props["data-route-group"]).toBe("editor");
    expect(bannerOf(element)).toBe(view);
  });

  it("denied: without a staff view (a parent, a child, signed out) there is no banner", async () => {
    currentStaffView.mockResolvedValue(null);
    const element = await Layout({ children: "screen" });
    expect(bannerOf(element)).toBeNull();
    expect(element.props.children[1]).toBe("screen");
  });

  it("cross-family: the layout passes no family data down", async () => {
    currentStaffView.mockResolvedValue(null);
    const element = await Layout({ children: "screen" });
    expect(JSON.stringify(element.props.children)).not.toContain("fam-");
  });
});
