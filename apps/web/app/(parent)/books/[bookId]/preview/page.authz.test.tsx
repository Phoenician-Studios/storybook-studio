import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /books/[bookId]/preview (SS-173), the parent's
// print checks with "Keep it" on personal-info notices. Only the signed-in
// parent; the checks load only behind the grown-up PIN, through the policy
// layer; another family's book is "not found". The data-access rules are
// tested in packages/db/test/access/keepForPrivatePrint.authz.test.ts.
// Synthetic data only.

const currentParent = vi.fn();
const getBook = vi.fn();
const getGrownUpPinStatus = vi.fn();
const checkBookForRelease = vi.fn();
const getBookPreflight = vi.fn();
const getBookPdf = vi.fn();
const listNotedPictures = vi.fn();
const issueAssetDownloadUrl = vi.fn();
const db = { synthetic: true };
const media = { bucket: { synthetic: "bucket" } };
const releasePictureOptions = vi.fn<(...args: unknown[]) => Promise<object>>(async () => ({}));
const imageModerationDemoOn = vi.fn(async () => false);
vi.mock("@/lib/moderation/server", () => ({
  releasePictureOptions: (...args: unknown[]) => releasePictureOptions(...args),
  imageModerationDemoOn: () => imageModerationDemoOn(),
}));
const shareLinksOpenFor = vi.fn<(familyId: string) => Promise<boolean>>(async () => false);
vi.mock("@/lib/share/open", () => ({ shareLinksOpenFor: (familyId: string) => shareLinksOpenFor(familyId) }));
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, media, appEnv: "local" }) }));
vi.mock("@/lib/preview/actions", () => ({ keepForPrivatePrintAction: async () => undefined }));
vi.mock("@/lib/preview/approvalActions", () => ({ approveBookAction: async () => undefined, sendForApprovalAction: async () => undefined }));
vi.mock("@/lib/grownUp/actions", () => ({ unlockGrownUpAction: async () => undefined }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getBook: (...args: unknown[]) => getBook(...args),
  getGrownUpPinStatus: (...args: unknown[]) => getGrownUpPinStatus(...args),
  checkBookForRelease: (...args: unknown[]) => checkBookForRelease(...args),
  getBookPreflight: (...args: unknown[]) => getBookPreflight(...args),
  getBookPdf: (...args: unknown[]) => getBookPdf(...args),
  listNotedPictures: (...args: unknown[]) => listNotedPictures(...args),
  issueAssetDownloadUrl: (...args: unknown[]) => issueAssetDownloadUrl(...args),
}));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
class NotFound extends Error {}
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
  notFound: () => {
    throw new NotFound();
  },
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { default: Page } = await import("./page");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const parentAPin = { ...parentA, grownUpPinVerified: true } as const;
const props = (bookId = "book-a", search: Record<string, string> = {}) => ({ params: Promise.resolve({ bookId }), searchParams: Promise.resolve(search) });
const check = {
  kind: "private_print",
  cleared: false,
  personalInfo: [
    { field: "page_text", pagePosition: 11, pageId: "page-12", revision: 1_700_000_000_000, keptForPrivatePrint: false, keepable: true },
    { field: "dedication", pagePosition: null, pageId: null, revision: 0, keptForPrivatePrint: true, keepable: true },
    { field: "page_text", pagePosition: 2, pageId: "page-3", revision: 5, keptForPrivatePrint: false, keepable: false },
  ],
  changesRequested: [],
  otherReview: false,
};

const preflight = {
  bookId: "book-a",
  product: "hardcover_8_5x8_5",
  result: {
    issues: [
      { check: "picture_resolution", code: "very_low_resolution", severity: "blocking", page: 4, dpi: 117 },
      { check: "empty_pages", code: "empty_page", severity: "warning", page: 9 },
    ],
    passed: ["page_count", "text_edge"],
    printedPages: 24,
    approvable: false,
  },
  originalArtPages: [],
};

beforeEach(() => {
  currentParent.mockReset();
  getBook.mockReset();
  getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a", title: "Synthetic Book A", mode: "kid", status: "review", lastEditedAt: new Date(0), originalArtSpread: false });
  getGrownUpPinStatus.mockReset();
  getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: true });
  checkBookForRelease.mockReset();
  checkBookForRelease.mockResolvedValue(check);
  getBookPreflight.mockReset();
  getBookPreflight.mockResolvedValue(preflight);
  getBookPdf.mockReset();
  getBookPdf.mockResolvedValue({ kind: "none" });
  listNotedPictures.mockReset();
  listNotedPictures.mockResolvedValue([]);
  issueAssetDownloadUrl.mockReset();
  issueAssetDownloadUrl.mockImplementation(async (_ctx: unknown, _media: unknown, id: string) => ({ url: `/media/synthetic-${id}`, expiresAt: new Date(0) }));
  imageModerationDemoOn.mockReset();
  imageModerationDemoOn.mockResolvedValue(false);
  releasePictureOptions.mockReset();
  releasePictureOptions.mockResolvedValue({});
});

describe("/books/[bookId]/preview", () => {
  it("links to the book's share links (SS-103) only for an approved book, with the PIN open and the feature on", async () => {
    const link = 'href="/books/book-a/share"';
    const status = (value: string) => getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a", title: "Synthetic Book A", mode: "kid", status: value, lastEditedAt: new Date(0), originalArtSpread: false });
    currentParent.mockResolvedValue(parentAPin);
    status("approved");
    expect(renderToStaticMarkup(await Page(props()))).not.toContain(link);
    shareLinksOpenFor.mockResolvedValue(true);
    expect(renderToStaticMarkup(await Page(props()))).toContain(link);
    status("review");
    expect(renderToStaticMarkup(await Page(props()))).not.toContain(link);
    status("approved");
    currentParent.mockResolvedValue(parentA);
    expect(renderToStaticMarkup(await Page(props()))).not.toContain(link);
    shareLinksOpenFor.mockResolvedValue(false);
  });

  it("shows 'Demo: synthetic data only' (SS-199) when the release check sent pictures to image moderation in demo mode, only then", async () => {
    currentParent.mockResolvedValue(parentAPin);
    releasePictureOptions.mockResolvedValue({ picturesMustPass: true });
    imageModerationDemoOn.mockResolvedValue(true);
    expect(renderToStaticMarkup(await Page(props()))).toContain("Demo: synthetic data only");
    // Moderation not on for the family: no pictures were sent, no notice.
    releasePictureOptions.mockResolvedValue({});
    expect(renderToStaticMarkup(await Page(props()))).not.toContain("Demo: synthetic data only");
    // A signed vendor (not demo mode): no notice.
    releasePictureOptions.mockResolvedValue({ picturesMustPass: true });
    imageModerationDemoOn.mockResolvedValue(false);
    expect(renderToStaticMarkup(await Page(props()))).not.toContain("Demo: synthetic data only");
  });

  it("allowed: the parent with the PIN sees the private-print checks and Keep it on each keepable notice", async () => {
    currentParent.mockResolvedValue(parentAPin);
    const html = renderToStaticMarkup(await Page(props()));
    expect(checkBookForRelease).toHaveBeenCalledWith({ db, actor: parentAPin }, "book-a", "book.approve", {});
    expect(html).toContain("Print checks");
    expect(html).toContain("Page 12");
    expect(html).toContain("Keep it: Page 12");
    expect(html).toContain('name="revision" value="1700000000000"');
    // Kept: says so, and that sharing still needs a check.
    expect(html).toContain("Dedication:</b> kept for your printed copy");
    expect(html).toContain("Share links and the gallery still need a check");
    // Not keepable (a reviewer is involved): no button.
    expect(html).not.toContain("Keep it: Page 3");
    expect(html).toContain("Our team will check this before the book is printed.");
  });

  it("allowed: the parent with the PIN sees the layout print checks (SS-95), blocking issues apart from warnings", async () => {
    currentParent.mockResolvedValue(parentAPin);
    const html = renderToStaticMarkup(await Page(props()));
    expect(getBookPreflight).toHaveBeenCalledWith({ db, actor: parentAPin }, media.bucket, "book-a", "hardcover_8_5x8_5", { originalArt: false });
    expect(html).toContain("2 passed · 2 to look at");
    expect(html).toContain("24 pages: fits the 8.5 × 8.5 in hardcover");
    expect(html).toContain("Fix before approving");
    expect(html).toContain("Page 4: the picture is only 117 DPI");
    expect(html).toContain("Worth a look");
    expect(html).toContain("Page 9 has no words and no picture");
    expect(html).toContain("Not ready to print yet");
  });

  it("checks the format in ?trim=, and falls back to the hardcover for anything else", async () => {
    currentParent.mockResolvedValue(parentAPin);
    getBookPreflight.mockResolvedValue({ ...preflight, product: "softcover_8x8", result: { ...preflight.result, issues: [], passed: ["page_count"], approvable: true } });
    const html = renderToStaticMarkup(await Page(props("book-a", { trim: "softcover_8x8" })));
    expect(getBookPreflight).toHaveBeenCalledWith({ db, actor: parentAPin }, media.bucket, "book-a", "softcover_8x8", { originalArt: false });
    expect(html).toContain("fits the 8 × 8 in softcover");
    // "Keep it" carries the format back.
    expect(html).toContain('name="trim" value="softcover_8x8"');
    await Page(props("book-a", { trim: "poster" }));
    expect(getBookPreflight).toHaveBeenLastCalledWith({ db, actor: parentAPin }, media.bucket, "book-a", "hardcover_8_5x8_5", { originalArt: false });
  });

  it("denied: without the PIN, shows the grown-up PIN gate and loads no checks", async () => {
    currentParent.mockResolvedValue(parentA);
    getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: false });
    const html = renderToStaticMarkup(await Page(props()));
    expect(checkBookForRelease).not.toHaveBeenCalled();
    expect(getBookPreflight).not.toHaveBeenCalled();
    expect(html).not.toContain("Ready to print?");
    expect(html).toContain("Enter your grown-up PIN");
    expect(html).toContain('value="/books/book-a/preview"');
    expect(html).not.toContain("Keep it");
    // The format being checked comes back after the PIN (Codex review on PR #67).
    const softcover = renderToStaticMarkup(await Page(props("book-a", { trim: "softcover_8x8" })));
    expect(softcover).toContain('value="/books/book-a/preview?trim=softcover_8x8"');
  });

  it("denied: no parent session (signed out, or kid mode) goes to sign-in", async () => {
    currentParent.mockResolvedValue(null);
    await expect(Page(props())).rejects.toEqual(new Redirected("/sign-in"));
    expect(getBook).not.toHaveBeenCalled();
  });

  it("denied: another family's book (cross-family) is not found", async () => {
    currentParent.mockResolvedValue({ kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: true });
    getBook.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page(props())).rejects.toBeInstanceOf(NotFound);
    expect(checkBookForRelease).not.toHaveBeenCalled();
    expect(getBookPreflight).not.toHaveBeenCalled();
  });

  it("an unsafe book ID is not found", async () => {
    currentParent.mockResolvedValue(parentAPin);
    await expect(Page(props("../x"))).rejects.toBeInstanceOf(NotFound);
  });

  describe("grown-up approval (SS-96)", () => {
    const ready = { ...check, cleared: true, personalInfo: [] };
    const passing = { ...preflight, result: { ...preflight.result, issues: [], approvable: true } };

    it("allowed: a book in review that passes both checks offers 'looked through all N pages' and Approve for the format checked", async () => {
      currentParent.mockResolvedValue(parentAPin);
      checkBookForRelease.mockResolvedValue(ready);
      getBookPreflight.mockResolvedValue({ ...passing, product: "softcover_8x8" });
      const html = renderToStaticMarkup(await Page(props("book-a", { trim: "softcover_8x8" })));
      expect(html).toContain("Grown-up approval");
      expect(html).toContain("I’ve looked through all 24 pages");
      expect(html).toMatch(/<input type="checkbox" required="" [^>]*name="looked" value="yes"/);
      expect(html).toContain("Approve for print");
      expect(html).toContain('name="trim" value="softcover_8x8"');
    });

    it("no Approve while the words or the print checks hold the book", async () => {
      currentParent.mockResolvedValue(parentAPin);
      const blockedByPrint = renderToStaticMarkup(await Page(props()));
      expect(blockedByPrint).toContain("Grown-up approval");
      expect(blockedByPrint).not.toContain("Approve for print");
      checkBookForRelease.mockResolvedValue(check);
      getBookPreflight.mockResolvedValue(passing);
      expect(renderToStaticMarkup(await Page(props()))).not.toContain("Approve for print");
    });

    it("a draft offers Send for approval; an approved book says so", async () => {
      currentParent.mockResolvedValue(parentAPin);
      checkBookForRelease.mockResolvedValue(ready);
      getBookPreflight.mockResolvedValue(passing);
      getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a", title: "Synthetic Book A", mode: "kid", status: "draft", lastEditedAt: new Date(0), originalArtSpread: false });
      const draft = renderToStaticMarkup(await Page(props()));
      expect(draft).toContain("Send for approval");
      expect(draft).not.toContain("Approve for print");
      getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a", title: "Synthetic Book A", mode: "kid", status: "approved", lastEditedAt: new Date(0), originalArtSpread: false });
      const approved = renderToStaticMarkup(await Page(props("book-a", { approved: "1" })));
      expect(approved).toContain("Approved for print.");
      expect(approved).not.toContain("Approve for print<");
    });

    describe("pictures the safety check noted (SS-205)", () => {
      const noted = [
        { assetId: "asset-3", note: "fantasy_violence", place: "page", page: 3, ai: false },
        { assetId: "asset-5", note: "fantasy_violence", place: "page", page: 5, ai: true },
      ];

      it("shows each one with its page and the plain note, and the approval says they were shown", async () => {
        currentParent.mockResolvedValue(parentAPin);
        checkBookForRelease.mockResolvedValue(ready);
        getBookPreflight.mockResolvedValue(passing);
        listNotedPictures.mockResolvedValue(noted);
        const html = renderToStaticMarkup(await Page(props()));
        expect(listNotedPictures).toHaveBeenCalledWith({ db, actor: parentAPin }, "book-a", "book.approve", { originalArt: false });
        expect(html).toContain("Our safety check noticed some action or fantasy violence in these pictures.");
        expect(html).toContain('src="/media/synthetic-asset-3"');
        expect(html).toContain("Page 3");
        expect(html).toContain("Page 5");
        expect(html).toContain("AI helper</span>");
        expect(html).toContain('name="notedPicture" value="asset-3"');
        expect(html).toContain('name="notedPicture" value="asset-5"');
        expect(html).toContain("Approve for print");
      });

      it("a book without any says nothing about it", async () => {
        currentParent.mockResolvedValue(parentAPin);
        checkBookForRelease.mockResolvedValue(ready);
        getBookPreflight.mockResolvedValue(passing);
        const html = renderToStaticMarkup(await Page(props()));
        expect(html).not.toContain("safety check");
        expect(html).not.toContain("notedPicture");
      });

      it("a picture that can't be shown isn't sent as shown", async () => {
        currentParent.mockResolvedValue(parentAPin);
        checkBookForRelease.mockResolvedValue(ready);
        getBookPreflight.mockResolvedValue(passing);
        listNotedPictures.mockResolvedValue(noted.slice(0, 1));
        issueAssetDownloadUrl.mockRejectedValue(new InvalidInputError("asset"));
        const html = renderToStaticMarkup(await Page(props()));
        expect(html).toContain("We can’t show this picture right now");
        expect(html).not.toContain('name="notedPicture"');
      });

      it("denied: nothing is listed before the PIN", async () => {
        currentParent.mockResolvedValue(parentA);
        getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: false });
        await Page(props());
        expect(listNotedPictures).not.toHaveBeenCalled();
      });

      it("a book the picture check sent back to review offers approval again, not its old status", async () => {
        currentParent.mockResolvedValue(parentAPin);
        checkBookForRelease.mockResolvedValue(ready);
        getBookPreflight.mockResolvedValue(passing);
        listNotedPictures.mockResolvedValue(noted);
        const book = { id: "book-a", familyId: "fam-a", title: "Synthetic Book A", mode: "kid", lastEditedAt: new Date(0), originalArtSpread: false };
        getBook.mockResolvedValueOnce({ ...book, status: "approved" }).mockResolvedValue({ ...book, status: "review" });
        const html = renderToStaticMarkup(await Page(props()));
        expect(html).toContain("Approve for print");
        expect(getBookPdf).not.toHaveBeenCalled();
      });
    });

    describe("the Original art spread (SS-131)", () => {
      const book = (status: string, originalArtSpread: boolean) => ({ id: "book-a", familyId: "fam-a", title: "Synthetic Book A", mode: "kid", status, lastEditedAt: new Date(0), originalArtSpread });
      const withAiPages = { ...passing, originalArtPages: [2, 5] };
      const lastPreflightOptions = () => getBookPreflight.mock.calls.at(-1)?.[4];

      it("offers it on a book in review with AI pages, and the approval carries the choice the checks ran with", async () => {
        currentParent.mockResolvedValue(parentAPin);
        checkBookForRelease.mockResolvedValue(ready);
        getBookPreflight.mockResolvedValue(withAiPages);
        const off = renderToStaticMarkup(await Page(props()));
        expect(lastPreflightOptions()).toEqual({ originalArt: false });
        expect(off).toContain("Original art spread");
        expect(off).toContain("Pages 2 and 5 print an AI helper’s version of your child’s drawing.");
        expect(off).toContain('href="/books/book-a/preview?art=1"');
        expect(off).toContain('name="originalArt" value="no"');

        const on = renderToStaticMarkup(await Page(props("book-a", { art: "1", trim: "softcover_8x8" })));
        expect(lastPreflightOptions()).toEqual({ originalArt: true });
        expect(on).toContain("The print checks above include it.");
        expect(on).toContain('href="/books/book-a/preview?trim=softcover_8x8&amp;art=0"');
        expect(on).toContain('href="/books/book-a/flipbook?trim=softcover_8x8&amp;art=1"');
        expect(on).toContain('name="originalArt" value="yes"');
      });

      it("starts from the choice stored at the last approval, until the address says otherwise", async () => {
        currentParent.mockResolvedValue(parentAPin);
        checkBookForRelease.mockResolvedValue(ready);
        getBookPreflight.mockResolvedValue(withAiPages);
        getBook.mockResolvedValue(book("review", true));
        expect(renderToStaticMarkup(await Page(props()))).toContain('name="originalArt" value="yes"');
        expect(renderToStaticMarkup(await Page(props("book-a", { art: "0" })))).toContain('name="originalArt" value="no"');
        expect(lastPreflightOptions()).toEqual({ originalArt: false });
      });

      // Regression (Codex review on PR #120): "Keep it" reset the choice to the stored one.
      it("'Keep it' carries the choice being checked back; an approved book's notices carry none", async () => {
        currentParent.mockResolvedValue(parentAPin);
        getBookPreflight.mockResolvedValue(withAiPages);
        const added = renderToStaticMarkup(await Page(props("book-a", { art: "1" })));
        expect(added).toContain("Keep it: Page 12");
        expect(added).toContain('name="art" value="1"');
        getBook.mockResolvedValue(book("review", true));
        const leftOut = renderToStaticMarkup(await Page(props("book-a", { art: "0" })));
        expect(leftOut).toContain('name="art" value="0"');
        // No ?art=: the stored choice, carried explicitly.
        expect(renderToStaticMarkup(await Page(props()))).toContain('name="art" value="1"');
        getBook.mockResolvedValue(book("approved", true));
        expect(renderToStaticMarkup(await Page(props("book-a", { art: "0" })))).not.toContain('name="art"');
      });

      it("the PIN brings the parent back to the choice being checked", async () => {
        currentParent.mockResolvedValue(parentA);
        getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: false });
        const html = renderToStaticMarkup(await Page(props("book-a", { trim: "softcover_8x8", art: "1" })));
        expect(html).toContain('value="/books/book-a/preview?trim=softcover_8x8&amp;art=1"');
      });

      it("still offers it while a check holds the book, so the parent can take it out again", async () => {
        currentParent.mockResolvedValue(parentAPin);
        getBookPreflight.mockResolvedValue({ ...preflight, originalArtPages: [3] });
        const html = renderToStaticMarkup(await Page(props("book-a", { art: "1" })));
        expect(html).toContain("Page 3 prints an AI helper’s version");
        expect(html).toContain("Leave it out");
        expect(html).not.toContain("Approve for print");
      });

      it("isn't offered without AI pages; an approved book shows the stored choice and ignores the address", async () => {
        currentParent.mockResolvedValue(parentAPin);
        checkBookForRelease.mockResolvedValue(ready);
        getBookPreflight.mockResolvedValue(passing);
        const none = renderToStaticMarkup(await Page(props("book-a", { art: "1" })));
        expect(none).not.toContain("Original art spread");
        expect(none).toContain('name="originalArt" value="no"');

        getBookPreflight.mockResolvedValue(withAiPages);
        getBook.mockResolvedValue(book("approved", true));
        const approved = renderToStaticMarkup(await Page(props("book-a", { art: "0" })));
        expect(lastPreflightOptions()).toEqual({ originalArt: true });
        expect(approved).toContain("It ends with the Original art spread.");
        expect(approved).not.toContain("Leave it out");
      });
    });

    it("denied: without the PIN there is no approval panel", async () => {
      currentParent.mockResolvedValue(parentA);
      getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: false });
      expect(renderToStaticMarkup(await Page(props()))).not.toContain("Grown-up approval");
    });

    it("shows an approval refusal in plain words", async () => {
      currentParent.mockResolvedValue(parentAPin);
      expect(renderToStaticMarkup(await Page(props("book-a", { approveError: "changed" })))).toContain("The book changed while you were approving it.");
      expect(renderToStaticMarkup(await Page(props("book-a", { approveError: "<script>" })))).toContain("Something went wrong. Try again.");
    });
  });

  it("shows a refusal in plain words", async () => {
    currentParent.mockResolvedValue(parentAPin);
    const html = renderToStaticMarkup(await Page(props("book-a", { keepError: "staff" })));
    expect(html).toContain("Our team is checking this one");
  });

  describe("download a PDF (SS-104)", () => {
    const approvedBook = { id: "book-a", familyId: "fam-a", title: "Synthetic Book A", mode: "kid", status: "approved", lastEditedAt: new Date(0) };

    it("allowed: the parent with the PIN on an approved book can make a PDF, then download it once ready", async () => {
      currentParent.mockResolvedValue(parentAPin);
      getBook.mockResolvedValue(approvedBook);
      const none = renderToStaticMarkup(await Page(props()));
      expect(getBookPdf).toHaveBeenCalledWith({ db, actor: parentAPin }, media, "book-a", {});
      expect(none).toContain("Download a PDF");
      expect(none).toContain('action="/books/book-a/pdf"');
      expect(none).toContain("Make a PDF");
      getBookPdf.mockResolvedValue({ kind: "preparing" });
      expect(renderToStaticMarkup(await Page(props()))).toContain("Getting your PDF ready");
      getBookPdf.mockResolvedValue({ kind: "ready", url: "/books/book-a/pdf/v1.synthetic.token", byteSize: 2_400_000, expiresAt: new Date(Date.UTC(2026, 11, 18, 5)) });
      const ready = renderToStaticMarkup(await Page(props()));
      // The link signs a fresh URL on click; the token itself is never put in the page.
      expect(ready).toContain('href="/books/book-a/pdf"');
      expect(ready).not.toContain("v1.synthetic.token");
      expect(ready).toContain("Download PDF (2.4 MB)");
      getBookPdf.mockResolvedValue({ kind: "failed" });
      expect(renderToStaticMarkup(await Page(props()))).toContain("Try again");
    });

    it("no PDF panel for a book that isn't approved, or without the PIN", async () => {
      currentParent.mockResolvedValue(parentAPin);
      expect(renderToStaticMarkup(await Page(props()))).not.toContain("Download a PDF");
      currentParent.mockResolvedValue(parentA);
      getBook.mockResolvedValue(approvedBook);
      getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: false });
      expect(renderToStaticMarkup(await Page(props()))).not.toContain("Download a PDF");
      expect(getBookPdf).not.toHaveBeenCalled();
    });

    it("denied: when the policy refuses the PDF (no VPC), the panel is left out", async () => {
      currentParent.mockResolvedValue(parentAPin);
      getBook.mockResolvedValue(approvedBook);
      getBookPdf.mockRejectedValue(new AccessDeniedError("consent_required"));
      const html = renderToStaticMarkup(await Page(props()));
      expect(html).toContain("Grown-up approval");
      expect(html).not.toContain("Download a PDF");
    });

    it("shows a PDF refusal in plain words", async () => {
      currentParent.mockResolvedValue(parentAPin);
      getBook.mockResolvedValue(approvedBook);
      expect(renderToStaticMarkup(await Page(props("book-a", { pdfError: "rate_limited" })))).toContain("You’ve made a lot of PDFs today.");
      expect(renderToStaticMarkup(await Page(props("book-a", { pdfError: "<script>" })))).toContain("Something went wrong. Try again.");
    });
  });
});
