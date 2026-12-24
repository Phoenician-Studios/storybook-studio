import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /books/[bookId]/people (SS-87): the book, its
// contributors and the family's children are read through the policy layer
// as the verified parent (tested against a local D1 in packages/db
// contributors.authz). Another family's book is "not found"; signed out (or
// kid mode, where currentParent is null) goes to sign-in. Synthetic data only.

const currentParent = vi.fn();
const getBook = vi.fn();
const listBookContributors = vi.fn();
const listChildProfiles = vi.fn();
const listPageCredits = vi.fn();
const listFamilyBooks = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/books/contributorActions", () => ({ setBookModeAction: async () => undefined, setContributorRolesAction: async () => undefined, reassignPageCreditAction: async () => undefined }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getBook: (...args: unknown[]) => getBook(...args),
  listBookContributors: (...args: unknown[]) => listBookContributors(...args),
  listPageCredits: (...args: unknown[]) => listPageCredits(...args),
  listFamilyBooks: (...args: unknown[]) => listFamilyBooks(...args),
  listChildProfiles: (...args: unknown[]) => listChildProfiles(...args),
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

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const props = (result?: string) => ({ params: Promise.resolve({ bookId: "book-a" }), searchParams: Promise.resolve(result ? { result } : {}) });

beforeEach(() => {
  for (const fn of [currentParent, getBook, listBookContributors, listChildProfiles, listPageCredits, listFamilyBooks]) fn.mockReset();
  listFamilyBooks.mockResolvedValue([]);
  listPageCredits.mockResolvedValue([]);
  currentParent.mockResolvedValue(null);
  getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a", title: "Pip's night", mode: "kid", status: "draft", lastEditedAt: new Date(0) });
  listBookContributors.mockResolvedValue([
    { person: { kind: "child", childProfileId: "child-a" }, roles: ["writer", "illustrator"], inFamily: true },
    { person: { kind: "parent", parentUserId: "parent-b" }, roles: ["writer"], inFamily: false },
  ]);
  listChildProfiles.mockResolvedValue([
    { id: "child-a", familyId: "fam-a", nickname: "Pip", ageBand: "5-8", avatar: "fox", aiLevel: "off" },
    { id: "child-s", familyId: "fam-a", nickname: "Wren", ageBand: "9-12", avatar: "owl", aiLevel: "off" },
  ]);
});

describe("/books/[bookId]/people", () => {
  it("allowed: the parent sees each family member with their roles and the book's mode, read as the parent", async () => {
    currentParent.mockResolvedValue(parentA);
    const html = renderToStaticMarkup(await Page(props("credited")));
    for (const fn of [getBook, listBookContributors]) expect(fn).toHaveBeenCalledWith({ db, actor: parentA }, "book-a");
    expect(listChildProfiles).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    expect(html).toContain("Pip");
    expect(html).toContain("Wren");
    expect(html).toContain("One invited grown-up is");
    expect(html).toContain("Their pages stay theirs");
    // Pip's two roles are ticked, Wren has none.
    expect((html.match(/checked=""/g) ?? []).length).toBe(3); // two roles + the mode radio
  });

  it("allowed: the parent sees who made each page and can give each part only to someone who does it (SS-88)", async () => {
    currentParent.mockResolvedValue(parentA);
    listPageCredits.mockResolvedValue([
      { pageId: "page-1", position: 0, writer: { kind: "child", childProfileId: "child-a" }, illustrator: null },
    ]);
    const html = renderToStaticMarkup(await Page(props("no_role")));
    expect(listPageCredits).toHaveBeenCalledWith({ db, actor: parentA }, "book-a");
    expect(html).toContain("Words by <strong class=\"font-strong\">Pip");
    expect(html).toContain("Pictures by <strong class=\"font-strong\">No one yet");
    expect(html).toMatch(/Save<span class="sr-only"> pictures on page (<!-- -->)?1</);
    expect(html).toContain("Tick their box above first");
    // Pictures: only Pip draws, so only Pip is offered (the invited writer isn't).
    const pictures = /aria-label="Pictures by on page 1"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? "";
    expect(pictures).toContain("child:child-a");
    expect(pictures).not.toContain("parent:parent-b");
    // Words: Pip and the invited grown-up who writes.
    const words = /aria-label="Words by on page 1"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? "";
    expect(words).toContain("child:child-a");
    expect(words).toContain("An invited grown-up");
  });

  it("names an untitled book by its hero, as the bookshelf does (SS-229)", async () => {
    currentParent.mockResolvedValue(parentA);
    const untitled = { id: "book-a", familyId: "fam-a", title: "", mode: "parent", status: "draft", lastEditedAt: new Date(0) };
    getBook.mockResolvedValue(untitled);
    listFamilyBooks.mockResolvedValue([{ ...untitled, hero: { kind: "typed", text: "Synthetic Hero" }, hasPages: false }]);
    expect(renderToStaticMarkup(await Page(props()))).toContain("Who’s making “Synthetic Hero”");
    expect(listFamilyBooks).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
  });

  it("denied: signed out, or in kid mode, goes to sign-in and reads nothing", async () => {
    await expect(Page(props())).rejects.toBeInstanceOf(Redirected);
    expect(getBook).not.toHaveBeenCalled();
  });

  it("cross-family: another family's book is not found", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    getBook.mockRejectedValue(new AccessDeniedError("outside_family"));
    listBookContributors.mockRejectedValue(new AccessDeniedError("outside_family"));
    listPageCredits.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page(props())).rejects.toBeInstanceOf(NotFound);
    expect(listChildProfiles).not.toHaveBeenCalled();
  });
});
