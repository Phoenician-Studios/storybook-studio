import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for the (editor) layout. It loads no family data: each
// page checks the session and the policy layer. It reads the god view (SS-190),
// so a staff member viewing these screens sees the banner with Exit, and
// whether a parent is signed in (SS-216), who alone gets the app's
// menu. A signed-in child gets the way to their own home (SS-217) and the child's
// parts of the book (SS-243) instead. Synthetic data only.

const currentStaffView = vi.fn();
const currentParent = vi.fn();
const currentChild = vi.fn();
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent(), currentChild: () => currentChild() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/books/book-a/plan" }));
vi.mock("@/lib/staffView/session", () => ({ currentStaffView: () => currentStaffView() }));
vi.mock("@/components/staffView/StaffViewBanner", () => ({ MaybeStaffViewBanner: () => null }));
vi.mock("@fontsource/fredoka/500.css", () => ({}));
vi.mock("@fontsource/fredoka/600.css", () => ({}));
vi.mock("@fontsource/atkinson-hyperlegible/400.css", () => ({}));
vi.mock("@fontsource/atkinson-hyperlegible/700.css", () => ({}));

const { default: Layout } = await import("./layout");
const { renderToStaticMarkup } = await import("react-dom/server");
const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;

beforeEach(() => {
  currentStaffView.mockReset();
  currentParent.mockReset();
  currentParent.mockResolvedValue(null);
  currentChild.mockReset();
  currentChild.mockResolvedValue(null);
});

const hrefsOf = (element: unknown) => [...renderToStaticMarkup(element as ReactElement).matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1]);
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

  it("allowed: a signed-in parent gets the app's menu and the whole book's (SS-216, SS-243)", async () => {
    currentStaffView.mockResolvedValue(null);
    currentParent.mockResolvedValue(parentA);
    const element = await Layout({ children: "screen" });
    expect(hrefsOf(element.props.children[1])).toEqual([
      "/family",
      "/family",
      "/family/children",
      "/settings/privacy",
      "/family#kid-mode",
      ...["plan", "pages/1", "cover", "flipbook", "preview", "people"].map((part) => `/books/book-a/${part}`),
    ]);
  });

  it("allowed: a signed-in child gets the way to their own home, never the family area (SS-217)", async () => {
    currentStaffView.mockResolvedValue(null);
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    const element = await Layout({ children: "screen" });
    // Nor the parent's parts of the book: the checks, the people and sharing.
    expect(hrefsOf(element.props.children[1])).toEqual(["/kids/home", "/books/book-a/plan", "/books/book-a/pages/1", "/books/book-a/cover", "/books/book-a/flipbook"]);
  });

  it("denied: kid mode with no child signed in, or anyone signed out, gets no bar", async () => {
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
