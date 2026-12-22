import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /books/[bookId]/share (SS-103): only the
// signed-in parent, only while the feature is on; a new link only with the
// share_links consent, an approved book, the grown-up PIN and nothing held;
// another family's book is "not found". The data-access rules are tested in
// packages/db/test/access/shareLinks.authz.test.ts. Synthetic data only.

const mocks = {
  currentParent: vi.fn(),
  shareLinksOpenFor: vi.fn(),
  getBook: vi.fn(),
  listShareLinks: vi.fn(),
  getGrownUpPinStatus: vi.fn(),
  getConsentStatus: vi.fn(),
  checkBookForRelease: vi.fn(),
  listNotedPictures: vi.fn(),
  issueAssetDownloadUrl: vi.fn(),
};
const call = (name: keyof typeof mocks) => (...args: unknown[]) => mocks[name](...args) as unknown;
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentParent: () => mocks.currentParent() }));
vi.mock("@/lib/share/open", () => ({ shareLinksOpenFor: (id: string) => mocks.shareLinksOpenFor(id) }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, media: { bucket: {} } }) }));
vi.mock("@/lib/moderation/server", () => ({ releasePictureOptions: async () => ({}), imageModerationDemoOn: async () => false }));
vi.mock("@/lib/grownUp/actions", () => ({ unlockGrownUpAction: async () => undefined }));
vi.mock("@/lib/share/actions", () => ({ createShareLinkAction: async () => ({ kind: "idle" }), revokeShareLinkAction: async () => undefined }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getBook: call("getBook"),
  listShareLinks: call("listShareLinks"),
  getGrownUpPinStatus: call("getGrownUpPinStatus"),
  getConsentStatus: call("getConsentStatus"),
  checkBookForRelease: call("checkBookForRelease"),
  listNotedPictures: call("listNotedPictures"),
  issueAssetDownloadUrl: call("issueAssetDownloadUrl"),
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
const parentAPin = { ...parentA, grownUpPinVerified: true } as const;
const show = async (bookId = "book-a", search: Record<string, string> = {}) =>
  renderToStaticMarkup(await Page({ params: Promise.resolve({ bookId }), searchParams: Promise.resolve(search) }));
const bookIs = (status: string) => mocks.getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a", title: "Synthetic Book A", mode: "kid", status, lastEditedAt: new Date(0), originalArtSpread: true });
const clear = { kind: "public", cleared: true, personalInfo: [], changesRequested: [], otherReview: false };
const makeButton = "Make a link for 7 days";

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.currentParent.mockResolvedValue(parentAPin);
  mocks.shareLinksOpenFor.mockResolvedValue(true);
  bookIs("approved");
  mocks.listShareLinks.mockResolvedValue([]);
  mocks.getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: true });
  mocks.getConsentStatus.mockResolvedValue({ vpc: {}, granted: ["vpc", "share_links"], pendingDeletion: null });
  mocks.checkBookForRelease.mockResolvedValue(clear);
  mocks.listNotedPictures.mockResolvedValue([]);
  mocks.issueAssetDownloadUrl.mockImplementation(async (_ctx: unknown, _media: unknown, id: string) => ({ url: `/media/synthetic-${id}`, expiresAt: new Date(0) }));
});

describe("/books/[bookId]/share", () => {
  it("allowed: the parent with the PIN, the consent and an approved book can make a link", async () => {
    const html = await show();
    expect(html).toContain(makeButton);
    expect(html).toContain("This book has no characters, logos or artwork");
    expect(mocks.checkBookForRelease).toHaveBeenCalledWith({ db, actor: parentAPin }, "book-a", "book.createShareLink", {});
  });

  it("denied: signed out, kid mode, or the feature switched off: nothing about the book is read", async () => {
    mocks.currentParent.mockResolvedValue(null);
    await expect(show()).rejects.toMatchObject({ to: "/sign-in" });
    mocks.currentParent.mockResolvedValue(parentAPin);
    mocks.shareLinksOpenFor.mockResolvedValue(false);
    await expect(show()).rejects.toBeInstanceOf(NotFound);
    expect(mocks.shareLinksOpenFor).toHaveBeenCalledWith("fam-a");
    expect(mocks.getBook).not.toHaveBeenCalled();
  });

  it("cross-family: another family's book, a missing one and a bad ID are all not found", async () => {
    mocks.getBook.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(show("book-b")).rejects.toBeInstanceOf(NotFound);
    mocks.getBook.mockRejectedValue(new AccessDeniedError("not_found"));
    await expect(show("none")).rejects.toBeInstanceOf(NotFound);
    await expect(show("../x")).rejects.toBeInstanceOf(NotFound);
  });

  it("asks for the consent, then the approval, then the PIN, and offers no link before all three", async () => {
    mocks.getConsentStatus.mockResolvedValue({ vpc: {}, granted: ["vpc"], pendingDeletion: null });
    let html = await show();
    expect(html).toContain('href="/settings/consent"');
    expect(html).not.toContain(makeButton);
    mocks.getConsentStatus.mockResolvedValue({ vpc: {}, granted: ["vpc", "share_links"], pendingDeletion: null });
    bookIs("review");
    html = await show();
    expect(html).toContain("once you’ve approved it");
    expect(html).not.toContain(makeButton);
    bookIs("approved");
    mocks.currentParent.mockResolvedValue(parentA);
    mocks.getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: false });
    html = await show();
    expect(html).toContain("Enter your grown-up PIN");
    expect(html).toContain("again for each link");
    expect(html).toContain('value="/books/book-a/share"');
    expect(html).not.toContain(makeButton);
    expect(mocks.checkBookForRelease).not.toHaveBeenCalled();
  });

  it("shows the pictures the safety check noted (SS-205) and names them in the form, as the approval does", async () => {
    mocks.listNotedPictures.mockResolvedValue([{ assetId: "noted-1", note: "fantasy_violence", place: "page", page: 3, ai: false }]);
    const html = await show();
    expect(html).toContain("Pictures to look at");
    expect(html).toContain("you can make a link");
    expect(html).toContain('src="/media/synthetic-noted-1"');
    expect(html).toMatch(/<input type="hidden" name="notedPicture" value="noted-1"\/>/);
    // The book as approved: with its "Original art" spread.
    expect(mocks.listNotedPictures).toHaveBeenCalledWith({ db, actor: parentAPin }, "book-a", "book.createShareLink", { originalArt: true });
  });

  it("offers no link while something holds the book, and never says what was flagged", async () => {
    mocks.checkBookForRelease.mockResolvedValue({ ...clear, cleared: false, otherReview: true, personalInfo: [{ field: "page_text", pagePosition: 11, pageId: "p", revision: 0, keptForPrivatePrint: true, keepable: true }] });
    const html = await show();
    expect(html).not.toContain(makeButton);
    expect(html).toContain("(page 12)");
    expect(html).toContain("being checked by our team");
  });

  it("lists the links with Turn off, without the PIN and without the consent", async () => {
    mocks.currentParent.mockResolvedValue(parentA);
    mocks.getConsentStatus.mockResolvedValue({ vpc: null, granted: [], pendingDeletion: null });
    mocks.listShareLinks.mockResolvedValue([
      { id: "link-1", createdAt: new Date("2026-12-22T12:00:00Z"), expiresAt: new Date("2026-12-29T12:00:00Z"), working: true, views: 3, automatedViews: 1, recentViews: [{ viewedAt: new Date("2026-12-22T15:05:00Z"), device: "tablet", browser: "firefox", views: 2 }] },
      { id: "link-2", createdAt: new Date("2026-12-21T12:00:00Z"), expiresAt: new Date("2026-12-28T12:00:00Z"), working: false, views: 0, automatedViews: 0, recentViews: [] },
    ]);
    const html = await show("book-a", { off: "1" });
    expect(html).toContain("Works until December 29, 2026");
    expect(html).toContain("Not working");
    expect(html.match(/name="linkId"/g)).toHaveLength(2);
    expect(html).toContain("That link is off.");
    // How often and when each was opened (SS-105), without the PIN too; never who.
    expect(html).toContain("Opened 3 times");
    expect(html).toContain('dateTime="2026-12-22T15:05:00.000Z"');
    expect(html).toContain("Tablet, Firefox · 2 times");
    expect(html).toContain("Also loaded once by an app or a bot");
    expect(html).toContain("Not opened yet");
  });
});
