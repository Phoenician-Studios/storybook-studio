import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /family (SS-60, SS-61): the family
// bookshelf reads the family's consent status through the policy layer, for
// the session's own family, and points a family without consent to /consent.
// Synthetic data only.

const currentParent = vi.fn();
const getGrownUpPinStatus = vi.fn();
const getConsentStatus = vi.fn();
const listRetentionNotices = vi.fn();
const listFamilyBooks = vi.fn();
const listFamilyTurns = vi.fn();
const listChildProfiles = vi.fn();
const shareLinksOpenFor = vi.fn();
const db = { synthetic: true };
vi.mock("@/lib/share/open", () => ({ shareLinksOpenFor: (id: string) => shareLinksOpenFor(id) }));
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/grownUp/actions", () => ({ unlockGrownUpAction: async () => undefined }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getGrownUpPinStatus: (...args: unknown[]) => getGrownUpPinStatus(...args),
  getConsentStatus: (...args: unknown[]) => getConsentStatus(...args),
  listRetentionNotices: (...args: unknown[]) => listRetentionNotices(...args),
  listFamilyBooks: (...args: unknown[]) => listFamilyBooks(...args),
  listFamilyTurns: (...args: unknown[]) => listFamilyTurns(...args),
  listChildProfiles: (...args: unknown[]) => listChildProfiles(...args),
}));
vi.mock("@/lib/retention/actions", () => ({ keepDraftAction: async () => undefined }));
vi.mock("@/lib/planner/actions", () => ({ startStoryAction: async () => undefined }));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { default: Page } = await import("./page");

const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const params = (consent?: string) => ({ searchParams: Promise.resolve(consent ? { consent } : {}) });

beforeEach(() => {
  currentParent.mockReset();
  getGrownUpPinStatus.mockReset();
  // The grown-up PIN is set and the gate is open, unless a test says otherwise (SS-65).
  getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: true });
  getConsentStatus.mockReset();
  listRetentionNotices.mockReset();
  listRetentionNotices.mockResolvedValue([]);
  listFamilyBooks.mockReset();
  listFamilyBooks.mockResolvedValue([]);
  shareLinksOpenFor.mockReset();
  shareLinksOpenFor.mockResolvedValue(false);
  listFamilyTurns.mockReset();
  listFamilyTurns.mockResolvedValue([]);
  listChildProfiles.mockReset();
  listChildProfiles.mockResolvedValue([]);
});

describe("/family", () => {
  it("lists the family's books, read as the parent, each linking to who's making it (SS-87)", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc"] });
    listFamilyBooks.mockResolvedValue([{ id: "book-a", familyId: "fam-a", title: "", mode: "kid", status: "draft", lastEditedAt: new Date(0) }]);
    const html = renderToStaticMarkup(await Page(params()));
    expect(listFamilyBooks).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    expect(html).toContain("Untitled story");
    expect(html).toContain('href="/books/book-a/delete"');
    expect(html).toContain('href="/books/book-a/people"');
  });

  it("offers to write a book for the child, and links a parent-mode book to its planner with templates (SS-69)", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc"] });
    const book = { familyId: "fam-a", title: "", status: "draft", lastEditedAt: new Date(0) };
    listFamilyBooks.mockResolvedValue([
      { ...book, id: "book-p", mode: "parent" },
      { ...book, id: "book-k", mode: "kid" },
    ]);
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain("Write a book for your child");
    expect(html).toContain('href="/books/book-p/plan"');
    expect(html.match(/>Plan it</g)).toHaveLength(1);
  });

  it("names an untitled book by its hero, everywhere on the page (SS-229)", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc"] });
    const book = { familyId: "fam-a", title: "", mode: "parent", status: "draft", lastEditedAt: new Date(0), hasPages: false };
    listFamilyBooks.mockResolvedValue([
      { ...book, id: "book-a", hero: { kind: "typed", text: "Synthetic Hero" } },
      { ...book, id: "book-b", title: "Synthetic Title", hero: { kind: "typed", text: "Other Hero" } },
    ]);
    listFamilyTurns.mockResolvedValue([
      { bookId: "book-a", title: "", passedAt: new Date(0), pageNumber: 1, task: "write", next: { kind: "parent", parentUserId: "parent-a" }, isMine: true },
    ]);
    listRetentionNotices.mockResolvedValue([{ bookId: "book-a", title: "", deletesAfter: new Date("2031-01-01T00:00:00Z") }]);
    const html = renderToStaticMarkup(await Page(params()));
    // The cover, its Delete link, "Waiting on you" and the draft-deletion warning.
    expect(html.match(/Synthetic Hero/g)).toHaveLength(4);
    expect(html).toContain("Synthetic Title");
    expect(html).not.toContain("Other Hero");
    expect(html).not.toContain("Untitled");
  });

  it.each([
    ["draft", false, "/books/book-a/plan"],
    ["draft", true, "/books/book-a/pages/1"],
    ["review", true, "/books/book-a/preview"],
    ["approved", true, "/books/book-a/read"],
    ["printed", true, "/books/book-a/read"],
  ])("the cover of a %s book (pages made: %s) opens %s (SS-229)", async (status, hasPages, href) => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc"] });
    listFamilyBooks.mockResolvedValue([{ id: "book-a", familyId: "fam-a", title: "Synthetic", mode: "kid", status, lastEditedAt: new Date(0), hero: null, hasPages }]);
    const html = renderToStaticMarkup(await Page(params()));
    expect(/<a [^>]*href="([^"]+)"[^>]*><div class="relative aspect-square/.exec(html)?.[1]).toBe(href);
  });

  it("links an approved or printed book to the web flipbook viewer, and no other book (SS-102)", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc"] });
    const book = { familyId: "fam-a", title: "Synthetic", mode: "kid", lastEditedAt: new Date(0) };
    listFamilyBooks.mockResolvedValue([
      { ...book, id: "book-d", status: "draft" },
      { ...book, id: "book-r", status: "review" },
      { ...book, id: "book-a", status: "approved" },
      { ...book, id: "book-p", status: "printed" },
    ]);
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain('href="/books/book-a/read"');
    expect(html).toContain('href="/books/book-p/read"');
    expect(html).not.toContain('href="/books/book-d/read"');
    expect(html).not.toContain('href="/books/book-r/read"');
  });

  it("offers to share a finished book only while share links are open for this family (SS-103, SS-216)", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc"] });
    const book = { familyId: "fam-a", title: "Synthetic", mode: "kid", lastEditedAt: new Date(0) };
    listFamilyBooks.mockResolvedValue([
      { ...book, id: "book-d", status: "draft" },
      { ...book, id: "book-a", status: "approved" },
    ]);
    expect(renderToStaticMarkup(await Page(params()))).not.toContain("/share");
    shareLinksOpenFor.mockResolvedValue(true);
    const html = renderToStaticMarkup(await Page(params()));
    expect(shareLinksOpenFor).toHaveBeenCalledWith("fam-a");
    expect(html).toContain('href="/books/book-a/share"');
    expect(html).not.toContain('href="/books/book-d/share"');
  });

  it("shows whose turn it is on each book, read as the parent (SS-89)", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc"] });
    const book = { familyId: "fam-a", title: "Synthetic", mode: "kid", status: "draft", lastEditedAt: new Date(0) };
    listFamilyBooks.mockResolvedValue([
      { ...book, id: "book-a" },
      { ...book, id: "book-b" },
      { ...book, id: "book-c" },
    ]);
    const turn = { title: "Synthetic", passedAt: new Date(0), pageNumber: 2, task: "draw" };
    listFamilyTurns.mockResolvedValue([
      { ...turn, bookId: "book-a", next: { kind: "child", childProfileId: "child-a" }, isMine: false },
      { ...turn, bookId: "book-b", next: { kind: "parent", parentUserId: "parent-a" }, isMine: true, task: "write", pageNumber: null },
    ]);
    listChildProfiles.mockResolvedValue([{ id: "child-a", familyId: "fam-a", nickname: "Kid Aye", ageBand: "5-8", avatar: "avatar-fox", aiLevel: "off" }]);
    const html = renderToStaticMarkup(await Page(params()));
    expect(listFamilyTurns).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    expect(listChildProfiles).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    expect(html).toContain("Kid Aye’s turn: draw the picture on page 2");
    expect(html).toContain("Your turn: write the words anywhere in the book");
    expect(html.split('data-testid="book-turn"').length - 1).toBe(2);
  });

  it("puts what waits on the parent first: a book to approve and their own turn, never someone else's (SS-216)", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc"] });
    const book = { familyId: "fam-a", title: "Synthetic", mode: "kid", lastEditedAt: new Date(0) };
    listFamilyBooks.mockResolvedValue([
      { ...book, id: "book-r", status: "review" },
      { ...book, id: "book-t", status: "draft" },
      { ...book, id: "book-o", status: "draft" },
    ]);
    const turn = { title: "Synthetic", passedAt: new Date(0), pageNumber: 3, task: "write" };
    listFamilyTurns.mockResolvedValue([
      { ...turn, bookId: "book-t", next: { kind: "parent", parentUserId: "parent-a" }, isMine: true },
      { ...turn, bookId: "book-o", next: { kind: "parent", parentUserId: "parent-other" }, isMine: false },
    ]);
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain("Waiting on you");
    expect(html).toContain('href="/books/book-r/preview"');
    expect(html).toContain('href="/books/book-t/pages/3"');
    expect(html).not.toContain('href="/books/book-o/pages/3"');
  });

  it("lists the children and always offers to add one, once there is consent (SS-216)", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc"] });
    const empty = renderToStaticMarkup(await Page(params()));
    expect(empty).toContain('href="/family/children?open=add#add"');
    expect(empty).not.toContain("Waiting on you");
    listChildProfiles.mockResolvedValue([{ id: "child-a", familyId: "fam-a", nickname: "Kid Aye", ageBand: "5-8", avatar: "avatar-fox", aiLevel: "off" }]);
    const html = renderToStaticMarkup(await Page(params()));
    expect(html).toContain("Kid Aye");
    expect(html).toContain('href="/family/children?open=add#add"');
    getConsentStatus.mockResolvedValue({ vpc: null, granted: [] });
    const before = renderToStaticMarkup(await Page(params()));
    expect(before).not.toContain('href="/family/children?open=add#add"');
    expect(before).not.toContain("Write a book for your child");
  });

  it("a parent without a grown-up PIN is asked to set one first, before consent and kid mode (SS-65)", async () => {
    currentParent.mockResolvedValue(parentA);
    getGrownUpPinStatus.mockResolvedValue({ isSet: false, unlocked: false });
    getConsentStatus.mockResolvedValue({ vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc"] });
    const html = renderToStaticMarkup(await Page(params()));
    expect(getGrownUpPinStatus).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    expect(html).toContain("Next: set your grown-up PIN");
    expect(html).toContain('href="/settings/grown-up-pin"');
    expect(html).not.toContain("Start kid mode");
  });

  it("allowed: a family without consent is pointed to the notice and consent step", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: null, granted: [] });
    const html = renderToStaticMarkup(await Page(params()));
    expect(getConsentStatus).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    expect(html).toContain('href="/consent"');
    expect(html).not.toContain("Start kid mode");
  });

  it("allowed: a family with consent sees the confirmation and no consent prompt", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc"] });
    const html = renderToStaticMarkup(await Page(params("recorded")));
    expect(html).toContain("consent is recorded");
    expect(html).not.toContain('href="/consent"');
    // SS-64: the parent can hand the device to a child once VPC is on record.
    expect(html).toContain("Start kid mode");
  });

  it("denied: anyone without a verified session goes to sign-in", async () => {
    currentParent.mockResolvedValue(null);
    await expect(Page(params())).rejects.toEqual(new Redirected("/sign-in"));
    expect(getConsentStatus).not.toHaveBeenCalled();
  });

  it("cross-family: reads only the session's family, and a policy denial renders nothing", async () => {
    const parentB = { ...parentA, parentUserId: "parent-b", familyId: "fam-b" };
    currentParent.mockResolvedValue(parentB);
    getConsentStatus.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page(params())).rejects.toBeInstanceOf(AccessDeniedError);
    expect(getConsentStatus).toHaveBeenCalledWith({ db, actor: parentB }, "fam-b");
  });

  it("shows the family's drafts due for retention deletion, read for the session's own family (SS-115)", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: { method: "local_test", noticeVersion: "n", recordedAt: new Date(0) }, granted: ["vpc"] });
    listRetentionNotices.mockResolvedValue([{ bookId: "book-a", title: "Synthetic draft", deletesAfter: new Date("2031-01-01T00:00:00Z") }]);
    const html = renderToStaticMarkup(await Page(params()));
    expect(listRetentionNotices).toHaveBeenCalledWith({ db, actor: parentA }, "fam-a");
    expect(html).toContain("Drafts we’ll delete soon");
    expect(html).toContain("Synthetic draft");
    expect(html).toContain("January 1, 2031");
    expect(html).toContain("Keep this draft");
  });

  it("denied: a refused notice read fails the page instead of showing another family's drafts", async () => {
    currentParent.mockResolvedValue(parentA);
    getConsentStatus.mockResolvedValue({ vpc: null, granted: [] });
    listRetentionNotices.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page(params())).rejects.toBeInstanceOf(AccessDeniedError);
  });
});
