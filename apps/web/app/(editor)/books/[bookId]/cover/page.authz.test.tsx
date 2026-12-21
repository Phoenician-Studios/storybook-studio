import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /books/[bookId]/cover (SS-91): the actor is
// the verified session (the kid-mode child first, else the parent), and the
// cover is read through the policy layer as the book (`book.read`; tested
// against a local D1 in packages/db/test/access/cover.authz.test.ts).
// Someone else's book shows "not found". Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const getCover = vi.fn();
const getBookCredits = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/cover/actions", () => ({ saveCoverTextAction: vi.fn(), saveCoverThemeAction: vi.fn() }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getCover: (...args: unknown[]) => getCover(...args),
  getBookCredits: (...args: unknown[]) => getBookCredits(...args),
}));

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
    throw new NotFound();
  },
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { default: Page } = await import("./page");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const params = (bookId: string) => Promise.resolve({ bookId });
const view = { bookId: "book-a", title: "Pip and the Synthetic Night", bookTitle: "Pip and the Synthetic Night", backBlurb: "A made-up blurb.", dedication: "For Testgran", pageLayouts: ["picture_top", "spread"], originalArtCount: 0, themeId: "meadow" };

beforeEach(() => {
  for (const fn of [currentChild, currentParent, getCover, getBookCredits]) fn.mockReset();
  getBookCredits.mockResolvedValue({ writers: [], illustrators: [], authors: [], polishedWithAiHelpers: false, line: "Story and art by Kid Synth" });
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
});

describe("/books/[bookId]/cover", () => {
  it("allowed: the kid-mode child opens their book's cover, read as that child", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    getCover.mockResolvedValue(view);
    const html = renderToStaticMarkup(await Page({ params: params("book-a") }));
    expect(getCover).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
    expect(html).toContain("Pip and the Synthetic Night");
    expect(html).toContain("For Testgran");
    // The authors line from page credits (SS-92), read as the child; no link to reassign.
    expect(getBookCredits).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
    expect(html).toContain("Story and art by Kid Synth");
    expect(html).not.toContain("/books/book-a/people");
    // The saved theme (SS-200) is the one picked.
    expect(html).toMatch(/aria-label="Meadow" aria-pressed="true"/);
    expect(html).toMatch(/aria-label="Night sky" aria-pressed="false"/);
  });

  it("allowed: a parent opens a cover nobody has saved yet", async () => {
    currentParent.mockResolvedValue(parentA);
    getCover.mockResolvedValue({ ...view, title: "", backBlurb: null, dedication: null, pageLayouts: [] });
    const html = renderToStaticMarkup(await Page({ params: params("book-a") }));
    expect(getCover).toHaveBeenCalledWith({ db, actor: parentA }, "book-a");
    expect(html).toContain("Saved");
    // The parent gets the link to reassign pages.
    expect(html).toContain('href="/books/book-a/people"');
  });

  it("denied: signed out goes to the kid sign-in without reading anything", async () => {
    await expect(Page({ params: params("book-a") })).rejects.toBeInstanceOf(Redirected);
    expect(getCover).not.toHaveBeenCalled();
  });

  it("denied: a policy refusal (for example withdrawn consent) is not found", async () => {
    currentChild.mockResolvedValue(childA);
    getCover.mockRejectedValue(new AccessDeniedError("consent_required"));
    await expect(Page({ params: params("book-a") })).rejects.toBeInstanceOf(NotFound);
  });

  it("cross-family: another family's book (or a missing one) is not found", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    getCover.mockRejectedValue(new AccessDeniedError("outside_family"));
    getBookCredits.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page({ params: params("book-a") })).rejects.toBeInstanceOf(NotFound);
  });
});
