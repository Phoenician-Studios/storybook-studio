import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for the (editor) layout. It loads no family data: each
// page checks the session and the policy layer. It reads the god view (SS-190),
// so a staff member viewing these screens sees the banner with Exit, and
// whether a parent is signed in (SS-216), who alone gets the bar back to the
// bookshelf: a child in kid mode has no parent actor. Synthetic data only.

const currentStaffView = vi.fn();
const currentParent = vi.fn();
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/staffView/session", () => ({ currentStaffView: () => currentStaffView() }));
vi.mock("@/components/staffView/StaffViewBanner", () => ({ MaybeStaffViewBanner: () => null }));
vi.mock("@fontsource/fredoka/500.css", () => ({}));
vi.mock("@fontsource/fredoka/600.css", () => ({}));
vi.mock("@fontsource/atkinson-hyperlegible/400.css", () => ({}));
vi.mock("@fontsource/atkinson-hyperlegible/700.css", () => ({}));

const { default: Layout } = await import("./layout");
const { EditorBackBar } = await import("@/components/parent/EditorBackBar");
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;

beforeEach(() => {
  currentStaffView.mockReset();
  currentParent.mockReset();
  currentParent.mockResolvedValue(null);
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
    expect(element.props.children[2]).toBe("screen");
  });

  it("allowed: a signed-in parent gets the bar back to the bookshelf (SS-216)", async () => {
    currentStaffView.mockResolvedValue(null);
    currentParent.mockResolvedValue(parentA);
    const element = await Layout({ children: "screen" });
    expect((element.props.children[1] as { type: unknown }).type).toBe(EditorBackBar);
  });

  it("denied: a child in kid mode, or anyone signed out, gets no link to the family area", async () => {
    currentStaffView.mockResolvedValue(null);
    const element = await Layout({ children: "screen" });
    expect(element.props.children[1]).toBeNull();
  });

  it("cross-family: the layout passes no family data down", async () => {
    currentStaffView.mockResolvedValue(null);
    currentParent.mockResolvedValue(parentA);
    const element = await Layout({ children: "screen" });
    expect(JSON.stringify(element.props.children)).not.toContain("fam-");
  });
});
