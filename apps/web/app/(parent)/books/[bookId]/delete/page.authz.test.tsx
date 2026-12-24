import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /books/[bookId]/delete (SS-230): only a book on
// the signed-in parent's own shelf, and the delete button only behind the
// grown-up PIN. Synthetic data only.

const currentParent = vi.fn();
const listFamilyBooks = vi.fn();
const getGrownUpPinStatus = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/books/deleteAction", () => ({ deleteBookAction: async () => undefined }));
vi.mock("@/lib/grownUp/actions", () => ({ unlockGrownUpAction: async () => undefined }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  listFamilyBooks: (...args: unknown[]) => listFamilyBooks(...args),
  getGrownUpPinStatus: (...args: unknown[]) => getGrownUpPinStatus(...args),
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

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: true } as const;
const props = (bookId = "book-a", query: Record<string, string> = {}) => ({ params: Promise.resolve({ bookId }), searchParams: Promise.resolve(query) });

beforeEach(() => {
  for (const fn of [currentParent, listFamilyBooks, getGrownUpPinStatus]) fn.mockReset();
  currentParent.mockResolvedValue(parentA);
  getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: true });
  listFamilyBooks.mockResolvedValue([
    { id: "book-a", familyId: "fam-a", title: "", mode: "parent", status: "draft", lastEditedAt: new Date(0), hero: { kind: "typed", text: "Synthetic Hero" }, hasPages: false },
  ]);
});

describe("/books/[bookId]/delete", () => {
  it("allowed: names the book, says it can't be undone and asks for a tick", async () => {
    const html = renderToStaticMarkup(await Page(props()));
    expect(listFamilyBooks).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    expect(html).toContain("Delete “Synthetic Hero”?");
    expect(html).toContain("This can’t be undone");
    expect(html).toMatch(/<input[^>]*name="confirmDelete"[^>]*required|<input[^>]*required[^>]*name="confirmDelete"/);
    expect(html).toContain("Delete this book");
  });

  it.each([
    ["the gate is closed", { isSet: true, unlocked: false }, parentA],
    ["the session hasn't checked the PIN", { isSet: true, unlocked: true }, { ...parentA, grownUpPinVerified: false }],
  ])("denied: no delete button while %s", async (_why, pin, actor) => {
    getGrownUpPinStatus.mockResolvedValue(pin);
    currentParent.mockResolvedValue(actor);
    const html = renderToStaticMarkup(await Page(props()));
    expect(html).not.toContain("Delete this book");
    expect(html).toContain('value="/books/book-a/delete"');
  });

  it("says why it couldn't delete, and never names a legal hold", async () => {
    expect(renderToStaticMarkup(await Page(props("book-a", { error: "ordered" })))).toContain("still being made");
    const held = renderToStaticMarkup(await Page(props("book-a", { error: "held" })));
    expect(held).toContain("We can’t delete this right now");
    expect(held.toLowerCase()).not.toContain("legal");
  });

  it("denied: signed out, or in kid mode, goes to sign-in and reads nothing", async () => {
    currentParent.mockResolvedValue(null);
    await expect(Page(props())).rejects.toEqual(new Redirected("/sign-in"));
    expect(listFamilyBooks).not.toHaveBeenCalled();
  });

  it("cross-family: a book that isn't on this family's shelf is not found", async () => {
    await expect(Page(props("book-other"))).rejects.toBeInstanceOf(NotFound);
    listFamilyBooks.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page(props())).rejects.toBeInstanceOf(NotFound);
  });
});
