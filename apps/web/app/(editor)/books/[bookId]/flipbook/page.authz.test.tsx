import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /books/[bookId]/flipbook (SS-94): the actor is
// the verified session (the kid-mode child first, else the parent). The book
// and its pages are read through the policy layer as `book.read`, each
// picture's signed URL as `asset.read` (tested against a local D1 in
// packages/db). Someone else's book shows "not found". Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const getBook = vi.fn();
const listPages = vi.fn();
const getBookAiState = vi.fn();
const issueAssetDownloadUrl = vi.fn();
const db = { synthetic: true };
const media = { synthetic: "media" };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/preview/approvalActions", () => ({ sendForApprovalAction: async () => undefined }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, media, appEnv: "local" }) }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getBook: (...args: unknown[]) => getBook(...args),
  listPages: (...args: unknown[]) => listPages(...args),
  getBookAiState: (...args: unknown[]) => getBookAiState(...args),
  issueAssetDownloadUrl: (...args: unknown[]) => issueAssetDownloadUrl(...args),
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
  useRouter: () => ({ refresh: () => undefined }),
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { default: Page } = await import("./page");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const params = (bookId: string) => Promise.resolve({ bookId });
const noQuery = Promise.resolve({});

const pageRow = (id: string, position: number, text: string, layout = "picture_top") => ({
  id,
  bookId: "book-a",
  position,
  layout,
  text,
  writerContributorId: null,
  illustratorContributorId: null,
});

beforeEach(() => {
  for (const fn of [currentChild, currentParent, getBook, listPages, getBookAiState, issueAssetDownloadUrl]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
  getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a", title: "Synthetic Dragon Story", mode: "kid", status: "draft", lastEditedAt: new Date(0), originalArtSpread: false });
  listPages.mockResolvedValue([pageRow("page-1", 0, "Synthetic words on page one."), pageRow("page-2", 1, "Synthetic words on page two.")]);
  getBookAiState.mockResolvedValue({
    bookId: "book-a",
    polishedWithAiHelpers: true,
    pages: [
      { pageId: "page-1", position: 0, usedAiHelpers: false, picture: { kind: "original", assetId: "asset-1" } },
      { pageId: "page-2", position: 1, usedAiHelpers: true, picture: { kind: "ai_version", assetId: "asset-2", version: { provenance: { feature: "magic_polish" } } } },
    ],
  });
  issueAssetDownloadUrl.mockImplementation(async (_ctx: unknown, _media: unknown, assetId: string) => ({ url: `/media/token-${assetId}`, expiresAt: new Date(Date.now() + 5 * 60_000) }));
});

describe("/books/[bookId]/flipbook", () => {
  it("allowed: the kid-mode child sees their book's pages, read as that child, with signed picture URLs", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    const html = renderToStaticMarkup(await Page({ params: params("book-a"), searchParams: noQuery }));
    expect(getBook).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
    expect(listPages).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
    expect(getBookAiState).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
    expect(issueAssetDownloadUrl).toHaveBeenCalledWith({ db, actor: childA }, media, "asset-1");
    expect(html).toContain("Synthetic Dragon Story");
    // Page 1 alone on the right, as in a printed book.
    expect(html).toContain("Synthetic words on page one.");
    expect(html).toContain("/media/token-asset-1");
    expect(html).toContain("Page 1 of 24");
    expect(html).not.toContain('data-testid="print-guides"');
  });

  it("allowed: under the book, Send for approval for a draft, and where the book is otherwise (SS-96)", async () => {
    currentChild.mockResolvedValue(childA);
    const draft = renderToStaticMarkup(await Page({ params: params("book-a"), searchParams: noQuery }));
    expect(draft).toContain("Send for approval");
    expect(draft).toContain('name="bookId" value="book-a"');
    getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a", title: "Synthetic Dragon Story", mode: "kid", status: "review", lastEditedAt: new Date(0) });
    const sent = renderToStaticMarkup(await Page({ params: params("book-a"), searchParams: Promise.resolve({ sent: "1" }) }));
    expect(sent).not.toContain("Send for approval</button>");
    expect(sent).toContain("Sent! A grown-up will look at your book.");
    getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a", title: "Synthetic Dragon Story", mode: "kid", status: "approved", lastEditedAt: new Date(0) });
    expect(renderToStaticMarkup(await Page({ params: params("book-a"), searchParams: noQuery }))).toContain("A grown-up approved your book.");
  });

  it("links to the web flipbook viewer only once the book is approved or printed (SS-102)", async () => {
    currentChild.mockResolvedValue(childA);
    const link = 'href="/books/book-a/read"';
    for (const status of ["draft", "review"] as const) {
      getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a", title: "Synthetic Dragon Story", mode: "kid", status, lastEditedAt: new Date(0) });
      expect(renderToStaticMarkup(await Page({ params: params("book-a"), searchParams: noQuery }))).not.toContain(link);
    }
    for (const status of ["approved", "printed"] as const) {
      getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a", title: "Synthetic Dragon Story", mode: "kid", status, lastEditedAt: new Date(0) });
      expect(renderToStaticMarkup(await Page({ params: params("book-a"), searchParams: noQuery }))).toContain(link);
    }
  });

  it("shows the Original art spread (SS-131) as last approved, or as ?art= says while a grown-up decides", async () => {
    currentChild.mockResolvedValue(childA);
    // Page 2 shows an AI version (asset-2) of the child's own drawing (asset-2-original).
    listPages.mockResolvedValue([
      { ...pageRow("page-1", 0, "Synthetic words on page one."), drawingAssetId: "asset-1" },
      { ...pageRow("page-2", 1, "Synthetic words on page two."), drawingAssetId: "asset-2-original" },
    ]);
    const signedOriginal = () => issueAssetDownloadUrl.mock.calls.some((call) => call[2] === "asset-2-original");
    const open = async (query: Record<string, string>) => {
      issueAssetDownloadUrl.mockClear();
      renderToStaticMarkup(await Page({ params: params("book-a"), searchParams: Promise.resolve(query) }));
      return signedOriginal();
    };
    expect(await open({})).toBe(false);
    expect(await open({ art: "1" })).toBe(true);
    // The original is read as the session's child, through the policy layer.
    expect(issueAssetDownloadUrl).toHaveBeenCalledWith({ db, actor: childA }, media, "asset-2-original");
    getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a", title: "Synthetic Dragon Story", mode: "kid", status: "approved", lastEditedAt: new Date(0), originalArtSpread: true });
    expect(await open({})).toBe(true);
    expect(await open({ art: "0" })).toBe(false);
    // A words-only page prints no picture, so its original isn't in the spread (as print).
    listPages.mockResolvedValue([
      { ...pageRow("page-1", 0, "Synthetic words on page one."), drawingAssetId: "asset-1" },
      { ...pageRow("page-2", 1, "Synthetic words on page two.", "text_only"), drawingAssetId: "asset-2-original" },
    ]);
    expect(await open({ art: "1" })).toBe(false);
  });

  it("no Send for approval before the book has pages", async () => {
    currentChild.mockResolvedValue(childA);
    listPages.mockResolvedValue([]);
    expect(renderToStaticMarkup(await Page({ params: params("book-a"), searchParams: noQuery }))).not.toContain("Send for approval");
  });

  it("allowed: a parent opens the preflight view of the softcover", async () => {
    currentParent.mockResolvedValue(parentA);
    const html = renderToStaticMarkup(await Page({ params: params("book-a"), searchParams: Promise.resolve({ trim: "softcover_8x8", preflight: "1" }) }));
    expect(listPages).toHaveBeenCalledWith({ db, actor: parentA }, "book-a");
    expect(html).toContain('data-testid="print-guides"');
  });

  it("allowed: a picture whose upload isn't finished shows as no picture", async () => {
    currentParent.mockResolvedValue(parentA);
    issueAssetDownloadUrl.mockRejectedValue(new InvalidInputError("asset"));
    const html = renderToStaticMarkup(await Page({ params: params("book-a"), searchParams: noQuery }));
    expect(html).not.toContain("/media/");
  });

  it("denied: signed out goes to the kid sign-in without reading anything", async () => {
    await expect(Page({ params: params("book-a"), searchParams: noQuery })).rejects.toBeInstanceOf(Redirected);
    for (const fn of [getBook, listPages, getBookAiState, issueAssetDownloadUrl]) expect(fn).not.toHaveBeenCalled();
  });

  it("denied: a picture the actor may not read stops the page (not found)", async () => {
    currentParent.mockResolvedValue(parentA);
    issueAssetDownloadUrl.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page({ params: params("book-a"), searchParams: noQuery })).rejects.toBeInstanceOf(NotFound);
  });

  it("cross-family: another family's book (or a missing one) is not found", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    getBook.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page({ params: params("book-a"), searchParams: noQuery })).rejects.toBeInstanceOf(NotFound);
    for (const fn of [listPages, getBookAiState, issueAssetDownloadUrl]) expect(fn).not.toHaveBeenCalled();
  });
});
