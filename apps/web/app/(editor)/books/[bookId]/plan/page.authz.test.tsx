import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /books/[bookId]/plan (SS-67): the actor is the
// verified session (the kid-mode child first, else the parent), and the plan
// is read through the policy layer as the book (`book.read`; tested against a
// local D1 in packages/db). Someone else's book shows "not found". Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const getStoryPlan = vi.fn();
const getChildProfile = vi.fn();
const getBook = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getStoryPlan: (...args: unknown[]) => getStoryPlan(...args),
  getChildProfile: (...args: unknown[]) => getChildProfile(...args),
  getBook: (...args: unknown[]) => getBook(...args),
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
  for (const fn of [currentChild, currentParent, getStoryPlan, getChildProfile, getBook]) fn.mockReset();
  getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a", title: "", mode: "co", status: "draft", lastEditedAt: new Date(0) });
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

  it("a new plan opens the planner for the child's mode (Junior 5 to 8, Explorer 9 to 12), read as that child", async () => {
    currentChild.mockResolvedValue(childA);
    getStoryPlan.mockResolvedValue(null);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    expect(renderToStaticMarkup(await Page({ params: params("book-a") }))).toContain("Who is your story about?");
    expect(getChildProfile).toHaveBeenCalledWith({ db, actor: childA }, "child-a");
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "9-12" });
    expect(renderToStaticMarkup(await Page({ params: params("book-a") }))).toContain("Plot board");
  });

  it("a saved Explorer board opens the board, whoever opens it", async () => {
    currentParent.mockResolvedValue(parentA);
    getStoryPlan.mockResolvedValue({
      bookId: "book-a",
      structure: "explorer_board",
      answers: { character: { name: "Nell", traits: "", wants: "" }, setting: { place: "", when: "" }, storyType: null, board: { beginning: [], middle: [], end: [] } },
      pageCount: null,
      updatedAt: new Date(0),
    });
    const html = renderToStaticMarkup(await Page({ params: params("book-a") }));
    expect(html).toContain("Plot board");
    expect(html).toContain('value="Nell"');
    expect(getChildProfile).not.toHaveBeenCalled();
  });

  it("parent mode (SS-69): the family's parent opens a new plan on a parent-mode book with the five templates, read as the parent", async () => {
    currentParent.mockResolvedValue(parentA);
    getStoryPlan.mockResolvedValue(null);
    getBook.mockResolvedValue({ id: "book-p", familyId: "fam-a", title: "", mode: "parent", status: "draft", lastEditedAt: new Date(0) });
    const html = renderToStaticMarkup(await Page({ params: params("book-p") }));
    expect(getBook).toHaveBeenCalledWith({ db, actor: parentA }, "book-p");
    expect(html).toContain("Start from a template");
    for (const name of ["Bedtime story", "First day of school", "New sibling", "Family history", "Memory book"]) expect(html).toContain(name);
  });

  it("parent mode only: no templates for a parent on a book that isn't in parent mode, nor for a child on a parent-mode book", async () => {
    currentParent.mockResolvedValue(parentA);
    getStoryPlan.mockResolvedValue(null);
    let html = renderToStaticMarkup(await Page({ params: params("book-a") }));
    expect(html).toContain("Plot board");
    expect(html).not.toContain("Start from a template");

    currentChild.mockResolvedValue(childA);
    getBook.mockResolvedValue({ id: "book-p", familyId: "fam-a", title: "", mode: "parent", status: "draft", lastEditedAt: new Date(0) });
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "9-12" });
    html = renderToStaticMarkup(await Page({ params: params("book-p") }));
    expect(html).toContain("Plot board");
    expect(html).not.toContain("Start from a template");
  });

  it("a saved parent board opens with its template for the parent, and only a notice for a child", async () => {
    const saved = {
      bookId: "book-p",
      structure: "parent_board",
      answers: { character: { name: "Sam", traits: "", wants: "" }, setting: { place: "", when: "" }, storyType: null, template: "bedtime", board: { beginning: [], middle: [], end: [] } },
      pageCount: null,
      updatedAt: new Date(0),
    };
    getStoryPlan.mockResolvedValue(saved);
    getBook.mockResolvedValue({ id: "book-p", familyId: "fam-a", title: "", mode: "parent", status: "draft", lastEditedAt: new Date(0) });
    currentParent.mockResolvedValue(parentA);
    let html = renderToStaticMarkup(await Page({ params: params("book-p") }));
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('value="Sam"');

    currentChild.mockResolvedValue(childA);
    html = renderToStaticMarkup(await Page({ params: params("book-p") }));
    expect(html).toContain("A grown-up is planning this story.");
    expect(html).not.toContain("Sam");
  });

  it("a saved parent board on a book that has left parent mode opens as an Explorer board for everyone", async () => {
    getStoryPlan.mockResolvedValue({
      bookId: "book-a",
      structure: "parent_board",
      answers: { character: { name: "Sam", traits: "", wants: "" }, setting: { place: "", when: "" }, storyType: null, template: "bedtime", board: { beginning: [], middle: [], end: [] } },
      pageCount: null,
      updatedAt: new Date(0),
    });
    for (const actor of [parentA, childA]) {
      currentChild.mockResolvedValue(actor.kind === "child" ? actor : null);
      currentParent.mockResolvedValue(parentA);
      const html = renderToStaticMarkup(await Page({ params: params("book-a") }));
      expect(html).toContain("Plot board");
      expect(html).toContain('value="Sam"');
      expect(html).not.toContain("Start from a template");
      expect(html).not.toContain("A grown-up is planning this story.");
    }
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
