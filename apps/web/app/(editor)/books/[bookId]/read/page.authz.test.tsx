import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /books/[bookId]/read, the web flipbook viewer
// (SS-102): the actor is the verified session (the kid-mode child first, else
// the parent). The book is read through the policy layer as `book.read`
// (`getBookForReading`, tested against a local D1 in packages/db), and its
// pages are loaded only while it is approved. Someone else's book shows "not
// found". Read-aloud is offered only when the policy, the AI level and the
// switches all allow it. Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const getBookForReading = vi.fn();
const listReadAloudPages = vi.fn();
const getAiLevelForPage = vi.fn();
const listPages = vi.fn();
const getBookAiState = vi.fn();
const issueAssetDownloadUrl = vi.fn();
const aiHelperOpenFor = vi.fn();
const aiDemoModeOn = vi.fn();
const db = { synthetic: true };
const media = { synthetic: "media" };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, media, appEnv: "local" }) }));
vi.mock("@/lib/ai/server", () => ({ aiHelperOpenFor: (...args: unknown[]) => aiHelperOpenFor(...args), aiDemoModeOn: () => aiDemoModeOn() }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getBookForReading: (...args: unknown[]) => getBookForReading(...args),
  listReadAloudPages: (...args: unknown[]) => listReadAloudPages(...args),
  getAiLevelForPage: (...args: unknown[]) => getAiLevelForPage(...args),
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

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { default: Page } = await import("./page");
const { withoutPaddingPages } = await import("@/lib/viewer/bookViewerView");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const params = (bookId: string) => Promise.resolve({ bookId });

const bookRow = (status: "draft" | "review" | "approved" | "printed", contentRevision = 7, originalArtSpread = false) => ({
  id: "book-a",
  familyId: "fam-a",
  title: "Synthetic Dragon Story",
  mode: "kid",
  status,
  lastEditedAt: new Date(0),
  contentRevision,
  originalArtSpread,
  approved: status === "approved" || status === "printed",
});
const pageRow = (id: string, position: number, text: string) => ({ id, bookId: "book-a", position, layout: "picture_top", text, writerContributorId: null, illustratorContributorId: null });
const pageReads = [listPages, getBookAiState, issueAssetDownloadUrl, listReadAloudPages, getAiLevelForPage];

beforeEach(() => {
  for (const fn of [currentChild, currentParent, getBookForReading, aiHelperOpenFor, aiDemoModeOn, ...pageReads]) fn.mockReset();
  aiDemoModeOn.mockResolvedValue(false);
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
  getBookForReading.mockResolvedValue(bookRow("approved"));
  listPages.mockResolvedValue([pageRow("page-1", 0, "Synthetic words on page one."), pageRow("page-2", 1, "Synthetic words on page two.")]);
  getBookAiState.mockResolvedValue({
    bookId: "book-a",
    polishedWithAiHelpers: false,
    pages: [
      { pageId: "page-1", position: 0, usedAiHelpers: false, picture: { kind: "original", assetId: "asset-1" } },
      { pageId: "page-2", position: 1, usedAiHelpers: false, picture: null },
    ],
  });
  issueAssetDownloadUrl.mockImplementation(async (_ctx: unknown, _media: unknown, assetId: string) => ({ url: `/media/token-${assetId}`, expiresAt: new Date(Date.now() + 5 * 60_000) }));
  listReadAloudPages.mockResolvedValue([]);
  getAiLevelForPage.mockResolvedValue({ aiLevel: "light", scope: { familyId: "fam-a", bookId: "book-a", childProfileId: null } });
  aiHelperOpenFor.mockResolvedValue(false);
});

describe("/books/[bookId]/read", () => {
  it("allowed: the kid-mode child reads their approved book, read as that child, with signed picture URLs", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    const html = renderToStaticMarkup(await Page({ params: params("book-a") }));
    expect(getBookForReading).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
    expect(listPages).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
    expect(issueAssetDownloadUrl).toHaveBeenCalledWith({ db, actor: childA }, media, "asset-1");
    expect(html).toContain("Synthetic Dragon Story");
    expect(html).toContain("Synthetic words on page one.");
    expect(html).toContain("/media/token-asset-1");
    // The press's blank padding pages at the end are left out: 2 story pages and the 2 keepsake pages.
    expect(html).toContain("Page 1 of 4");
    expect(html).not.toContain('data-testid="print-guides"');
  });

  it("allowed: the parent reads a printed book", async () => {
    currentParent.mockResolvedValue(parentA);
    getBookForReading.mockResolvedValue(bookRow("printed"));
    const html = renderToStaticMarkup(await Page({ params: params("book-a") }));
    expect(listPages).toHaveBeenCalledWith({ db, actor: parentA }, "book-a");
    expect(html).toContain("Synthetic words on page one.");
  });

  it.each(["draft", "review"] as const)("a %s book shows no pages: nothing but where it stands, and no page is read", async (status) => {
    currentChild.mockResolvedValue(childA);
    getBookForReading.mockResolvedValue(bookRow(status));
    const html = renderToStaticMarkup(await Page({ params: params("book-a") }));
    for (const fn of pageReads) expect(fn).not.toHaveBeenCalled();
    expect(html).not.toContain("Synthetic words");
    expect(html).not.toContain("/media/");
    expect(html).toContain(status === "draft" ? "isn’t finished yet" : "waiting for a grown-up");
    expect(html).toContain('href="/books/book-a/flipbook"');
  });

  it("a book that went back to review while its pages loaded shows no pages", async () => {
    currentChild.mockResolvedValue(childA);
    getBookForReading.mockResolvedValueOnce(bookRow("approved", 7)).mockResolvedValueOnce(bookRow("review", 8));
    const html = renderToStaticMarkup(await Page({ params: params("book-a") }));
    expect(getBookForReading).toHaveBeenCalledTimes(2);
    expect(html).not.toContain("Synthetic words");
    expect(html).not.toContain("/media/");
    expect(html).toContain("waiting for a grown-up");
  });

  describe("the Original art spread (SS-131)", () => {
    // Page 2 shows an AI version (asset-2) of the child's own drawing (asset-2-original).
    beforeEach(() => {
      listPages.mockResolvedValue([
        { ...pageRow("page-1", 0, "Synthetic words on page one."), drawingAssetId: "asset-1" },
        { ...pageRow("page-2", 1, "Synthetic words on page two."), drawingAssetId: "asset-2-original" },
      ]);
      getBookAiState.mockResolvedValue({
        bookId: "book-a",
        polishedWithAiHelpers: true,
        pages: [
          { pageId: "page-1", position: 0, usedAiHelpers: false, picture: { kind: "original", assetId: "asset-1" } },
          { pageId: "page-2", position: 1, usedAiHelpers: true, picture: { kind: "ai_version", assetId: "asset-2", version: { provenance: { feature: "magic_polish" } } } },
        ],
      });
    });
    const signedOriginal = () => issueAssetDownloadUrl.mock.calls.some((call) => call[2] === "asset-2-original");

    it("is in the book only when the parent chose it at approval, as in print", async () => {
      currentChild.mockResolvedValue(childA);
      getBookForReading.mockResolvedValue(bookRow("approved", 7, true));
      renderToStaticMarkup(await Page({ params: params("book-a") }));
      expect(issueAssetDownloadUrl).toHaveBeenCalledWith({ db, actor: childA }, media, "asset-2-original");

      issueAssetDownloadUrl.mockClear();
      getBookForReading.mockResolvedValue(bookRow("approved", 7, false));
      renderToStaticMarkup(await Page({ params: params("book-a") }));
      expect(signedOriginal()).toBe(false);
    });

    it("a choice that changed while the pages loaded shows no pages", async () => {
      currentChild.mockResolvedValue(childA);
      getBookForReading.mockResolvedValueOnce(bookRow("approved", 7, false)).mockResolvedValueOnce(bookRow("approved", 7, true));
      expect(renderToStaticMarkup(await Page({ params: params("book-a") }))).not.toContain("Synthetic words");
    });
  });

  it("a book changed and approved again while its pages loaded shows no pages either (another revision)", async () => {
    currentParent.mockResolvedValue(parentA);
    getBookForReading.mockResolvedValueOnce(bookRow("approved", 7)).mockResolvedValueOnce(bookRow("approved", 9));
    const html = renderToStaticMarkup(await Page({ params: params("book-a") }));
    expect(html).not.toContain("Synthetic words");
  });

  describe("read-aloud", () => {
    it("shows 'Demo: synthetic data only' with read-aloud in AI demo mode (SS-199), and not without it", async () => {
      currentChild.mockResolvedValue(childA);
      listReadAloudPages.mockResolvedValue(["page-1"]);
      aiHelperOpenFor.mockResolvedValue(true);
      aiDemoModeOn.mockResolvedValue(true);
      expect(renderToStaticMarkup(await Page({ params: params("book-a") }))).toContain("Demo: synthetic data only");
      aiDemoModeOn.mockResolvedValue(false);
      expect(renderToStaticMarkup(await Page({ params: params("book-a") }))).not.toContain("Demo: synthetic data only");
      // No AI feature on the screen: no notice, even in demo mode.
      aiHelperOpenFor.mockResolvedValue(false);
      aiDemoModeOn.mockResolvedValue(true);
      expect(renderToStaticMarkup(await Page({ params: params("book-a") }))).not.toContain("Demo: synthetic data only");
    });

    it("is not offered while read-aloud is switched off (today: no signed speech vendor)", async () => {
      currentChild.mockResolvedValue(childA);
      listReadAloudPages.mockResolvedValue(["page-1", "page-2"]);
      const html = renderToStaticMarkup(await Page({ params: params("book-a") }));
      expect(aiHelperOpenFor).toHaveBeenCalledWith("read_aloud", "azure-speech-tts", "fam-a");
      expect(html).not.toContain("Hear page");
      expect(html).not.toContain("Computer voice");
    });

    it("is offered, labelled as a computer voice, when the policy, the AI level and the switches allow it", async () => {
      currentChild.mockResolvedValue(childA);
      listReadAloudPages.mockResolvedValue(["page-1", "page-2"]);
      aiHelperOpenFor.mockResolvedValue(true);
      const html = renderToStaticMarkup(await Page({ params: params("book-a") }));
      expect(listReadAloudPages).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
      expect(getAiLevelForPage).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-1" });
      expect(html).toContain("Hear page 1");
      expect(html).toContain("Computer voice");
    });

    it("is not offered at AI level Off, or to someone the policy wouldn't let ask (no AI level is read then)", async () => {
      currentChild.mockResolvedValue(childA);
      aiHelperOpenFor.mockResolvedValue(true);
      listReadAloudPages.mockResolvedValue(["page-1"]);
      getAiLevelForPage.mockResolvedValue({ aiLevel: "off", scope: { familyId: "fam-a", bookId: "book-a", childProfileId: "child-a" } });
      expect(renderToStaticMarkup(await Page({ params: params("book-a") }))).not.toContain("Hear page");

      getAiLevelForPage.mockClear();
      listReadAloudPages.mockResolvedValue([]);
      expect(renderToStaticMarkup(await Page({ params: params("book-a") }))).not.toContain("Hear page");
      expect(getAiLevelForPage).not.toHaveBeenCalled();
    });

    it("is not offered when the AI level read is denied (consent withdrawn meanwhile)", async () => {
      currentParent.mockResolvedValue(parentA);
      aiHelperOpenFor.mockResolvedValue(true);
      listReadAloudPages.mockResolvedValue(["page-1"]);
      getAiLevelForPage.mockRejectedValue(new AccessDeniedError("consent_required"));
      const html = renderToStaticMarkup(await Page({ params: params("book-a") }));
      expect(html).toContain("Synthetic words on page one.");
      expect(html).not.toContain("Hear page");
    });
  });

  it("denied: signed out goes to the kid sign-in without reading anything", async () => {
    await expect(Page({ params: params("book-a") })).rejects.toBeInstanceOf(Redirected);
    expect(getBookForReading).not.toHaveBeenCalled();
    for (const fn of pageReads) expect(fn).not.toHaveBeenCalled();
  });

  it("denied: a picture the actor may not read stops the page (not found)", async () => {
    currentParent.mockResolvedValue(parentA);
    issueAssetDownloadUrl.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page({ params: params("book-a") })).rejects.toBeInstanceOf(NotFound);
  });

  it("cross-family: another family's book (or a missing one) is not found, and none of its pages are read", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    getBookForReading.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page({ params: params("book-a") })).rejects.toBeInstanceOf(NotFound);
    for (const fn of pageReads) expect(fn).not.toHaveBeenCalled();
  });
});

describe("withoutPaddingPages", () => {
  it("drops the blank pages at the end only", () => {
    const blank = (number: number) => ({ number, kind: "blank" }) as const;
    const keepsake = { number: 3, kind: "keepsake", keepsake: "copyright", content: null } as const;
    expect(withoutPaddingPages([blank(1), blank(2), keepsake, blank(4), blank(5)])).toEqual([blank(1), blank(2), keepsake]);
    expect(withoutPaddingPages([])).toEqual([]);
  });
});
