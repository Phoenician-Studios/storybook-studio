import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /books/[bookId]/plan (SS-67): the actor is the
// verified session (the kid-mode child first, else the parent), and the plan
// is read through the policy layer as the book (`book.read`; tested against a
// local D1 in packages/db). Someone else's book shows "not found". Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const getStoryPlan = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getStoryPlan: (...args: unknown[]) => getStoryPlan(...args),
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

beforeEach(() => {
  for (const fn of [currentChild, currentParent, getStoryPlan]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
});

describe("/books/[bookId]/plan", () => {
  it("allowed: the kid-mode child opens their book's saved plan, read as that child", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    getStoryPlan.mockResolvedValue({ bookId: "book-a", structure: "junior_spine", answers: { hero: { kind: "typed", text: "Pip" } }, pageCount: null, updatedAt: new Date(0) });
    const html = renderToStaticMarkup(await Page({ params: params("book-a") }));
    expect(getStoryPlan).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
    expect(html).toContain("Pip");
  });

  it("allowed: a parent opens a plan nobody has started yet", async () => {
    currentParent.mockResolvedValue(parentA);
    getStoryPlan.mockResolvedValue(null);
    const html = renderToStaticMarkup(await Page({ params: params("book-a") }));
    expect(getStoryPlan).toHaveBeenCalledWith({ db, actor: parentA }, "book-a");
    expect(html).toContain("Saved");
  });

  it("denied: signed out goes to the kid sign-in without reading anything", async () => {
    await expect(Page({ params: params("book-a") })).rejects.toBeInstanceOf(Redirected);
    expect(getStoryPlan).not.toHaveBeenCalled();
  });

  it("cross-family: another family's book (or a missing one) is not found", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    getStoryPlan.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page({ params: params("book-a") })).rejects.toBeInstanceOf(NotFound);
  });
});
