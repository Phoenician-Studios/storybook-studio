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
const db = { synthetic: true };
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/preview/actions", () => ({ keepForPrivatePrintAction: async () => undefined }));
vi.mock("@/lib/grownUp/actions", () => ({ unlockGrownUpAction: async () => undefined }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getBook: (...args: unknown[]) => getBook(...args),
  getGrownUpPinStatus: (...args: unknown[]) => getGrownUpPinStatus(...args),
  checkBookForRelease: (...args: unknown[]) => checkBookForRelease(...args),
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

beforeEach(() => {
  currentParent.mockReset();
  getBook.mockReset();
  getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a", title: "Synthetic Book A", mode: "kid", status: "review", lastEditedAt: new Date(0) });
  getGrownUpPinStatus.mockReset();
  getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: true });
  checkBookForRelease.mockReset();
  checkBookForRelease.mockResolvedValue(check);
});

describe("/books/[bookId]/preview", () => {
  it("allowed: the parent with the PIN sees the private-print checks and Keep it on each keepable notice", async () => {
    currentParent.mockResolvedValue(parentAPin);
    const html = renderToStaticMarkup(await Page(props()));
    expect(checkBookForRelease).toHaveBeenCalledWith({ db, actor: parentAPin }, "book-a", "book.approve");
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

  it("denied: without the PIN, shows the grown-up PIN gate and loads no checks", async () => {
    currentParent.mockResolvedValue(parentA);
    getGrownUpPinStatus.mockResolvedValue({ isSet: true, unlocked: false });
    const html = renderToStaticMarkup(await Page(props()));
    expect(checkBookForRelease).not.toHaveBeenCalled();
    expect(html).toContain("Enter your grown-up PIN");
    expect(html).toContain('value="/books/book-a/preview"');
    expect(html).not.toContain("Keep it");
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
  });

  it("an unsafe book ID is not found", async () => {
    currentParent.mockResolvedValue(parentAPin);
    await expect(Page(props("../x"))).rejects.toBeInstanceOf(NotFound);
  });

  it("shows a refusal in plain words", async () => {
    currentParent.mockResolvedValue(parentAPin);
    const html = renderToStaticMarkup(await Page(props("book-a", { keepError: "staff" })));
    expect(html).toContain("Our team is checking this one");
  });
});
