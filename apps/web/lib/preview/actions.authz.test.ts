import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the "Keep it" server action (SS-173). The actor
// always comes from the verified session, never from the form; the form names
// only the notice (book, field, page) and the revision. The data-access layer
// refuses another family, a child, staff, a closed grown-up PIN gate and any
// flag the parent rule refuses; here we check the action passes the session's
// actor, maps each refusal to a safe outcome and never logs the words.
// Synthetic data only.

const currentParent = vi.fn();
const getBindings = vi.fn();
const keepForPrivatePrint = vi.fn();
const log = vi.fn();
vi.mock("@/lib/auth", () => ({ currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: () => getBindings() }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  keepForPrivatePrint: (...args: unknown[]) => keepForPrivatePrint(...args),
}));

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

const { AccessDeniedError, KeepNotAllowedError } = await import("@storybook-studio/db/access");
const { keepForPrivatePrintAction } = await import("./actions");

const parentAPin = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: true } as const;
const db = { synthetic: true };

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}
const notice = { bookId: "book-a", field: "page_text", pageId: "page-child", revision: "1700000000000" };

beforeEach(() => {
  currentParent.mockReset();
  getBindings.mockReset();
  keepForPrivatePrint.mockReset();
  log.mockReset();
  getBindings.mockResolvedValue({ db, appEnv: "local" });
  keepForPrivatePrint.mockResolvedValue({ kept: true });
});

describe("keepForPrivatePrintAction", () => {
  it("allowed: keeps the named notice as the session's parent, whatever IDs the form adds", async () => {
    currentParent.mockResolvedValue(parentAPin);
    await expect(keepForPrivatePrintAction(form({ ...notice, familyId: "fam-z", parentUserId: "parent-z" }))).rejects.toEqual(
      new Redirected("/books/book-a/preview?kept=1"),
    );
    expect(keepForPrivatePrint).toHaveBeenCalledWith({ db, actor: parentAPin }, { bookId: "book-a", field: "page_text", pageId: "page-child", revision: 1_700_000_000_000 });
  });

  // Regression (Codex review on PR #67): "Keep it" dropped the print format being checked.
  it("goes back to the format being checked, and ignores one that isn't a format", async () => {
    currentParent.mockResolvedValue(parentAPin);
    await expect(keepForPrivatePrintAction(form({ ...notice, trim: "softcover_8x8" }))).rejects.toEqual(new Redirected("/books/book-a/preview?trim=softcover_8x8&kept=1"));
    await expect(keepForPrivatePrintAction(form({ ...notice, trim: "https://evil.example.test" }))).rejects.toEqual(new Redirected("/books/book-a/preview?kept=1"));
    expect(keepForPrivatePrint).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ bookId: "book-a" }));
  });

  // Regression (Codex review on PR #120): "Keep it" reset the Original art choice being checked.
  it("goes back to the Original art choice being checked (SS-131), and ignores one that isn't 0 or 1", async () => {
    currentParent.mockResolvedValue(parentAPin);
    await expect(keepForPrivatePrintAction(form({ ...notice, trim: "softcover_8x8", art: "1" }))).rejects.toEqual(
      new Redirected("/books/book-a/preview?trim=softcover_8x8&art=1&kept=1"),
    );
    await expect(keepForPrivatePrintAction(form({ ...notice, art: "0" }))).rejects.toEqual(new Redirected("/books/book-a/preview?art=0&kept=1"));
    keepForPrivatePrint.mockRejectedValueOnce(new AccessDeniedError("grown_up_pin_required"));
    await expect(keepForPrivatePrintAction(form({ ...notice, art: "1" }))).rejects.toEqual(new Redirected("/books/book-a/preview?art=1&keepError=pin"));
    await expect(keepForPrivatePrintAction(form({ ...notice, art: "yes" }))).rejects.toEqual(new Redirected("/books/book-a/preview?kept=1"));
  });

  it("a book-level field sends no page", async () => {
    currentParent.mockResolvedValue(parentAPin);
    await expect(keepForPrivatePrintAction(form({ ...notice, field: "dedication", pageId: "" }))).rejects.toEqual(new Redirected("/books/book-a/preview?kept=1"));
    expect(keepForPrivatePrint).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ field: "dedication", pageId: null }));
  });

  it("denied: no session (or kid mode) goes to sign-in, and nothing is kept", async () => {
    currentParent.mockResolvedValue(null);
    await expect(keepForPrivatePrintAction(form(notice))).rejects.toEqual(new Redirected("/sign-in"));
    expect(keepForPrivatePrint).not.toHaveBeenCalled();
  });

  it("denied: without the grown-up PIN", async () => {
    currentParent.mockResolvedValue({ ...parentAPin, grownUpPinVerified: false });
    keepForPrivatePrint.mockRejectedValue(new AccessDeniedError("grown_up_pin_required"));
    await expect(keepForPrivatePrintAction(form(notice))).rejects.toEqual(new Redirected("/books/book-a/preview?keepError=pin"));
  });

  it("denied: another family's book (cross-family) looks like a missing one", async () => {
    currentParent.mockResolvedValue({ kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: true });
    keepForPrivatePrint.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(keepForPrivatePrintAction(form(notice))).rejects.toEqual(new Redirected("/family"));
  });

  it("refused by the parent rule: staff-only categories, staff review, a hold, changed words", async () => {
    currentParent.mockResolvedValue(parentAPin);
    const outcomes = [
      ["not_for_this_category", "not_allowed"],
      ["no_flag", "not_allowed"],
      ["staff_review", "staff"],
      ["review_hold", "staff"],
      ["content_changed", "changed"],
    ] as const;
    for (const [reason, outcome] of outcomes) {
      keepForPrivatePrint.mockRejectedValueOnce(new KeepNotAllowedError(reason));
      await expect(keepForPrivatePrintAction(form(notice)), reason).rejects.toEqual(new Redirected(`/books/book-a/preview?keepError=${outcome}`));
    }
  });

  it("rejects a bad form before the data layer, and an unsafe book ID never becomes a redirect", async () => {
    currentParent.mockResolvedValue(parentAPin);
    await expect(keepForPrivatePrintAction(form({ ...notice, field: "nickname" }))).rejects.toEqual(new Redirected("/books/book-a/preview?keepError=failed"));
    await expect(keepForPrivatePrintAction(form({ ...notice, revision: "-3" }))).rejects.toEqual(new Redirected("/books/book-a/preview?keepError=failed"));
    await expect(keepForPrivatePrintAction(form({ ...notice, bookId: "../../evil.example" }))).rejects.toEqual(new Redirected("/family"));
    expect(keepForPrivatePrint).not.toHaveBeenCalled();
  });

  it("never logs the book's words or IDs", async () => {
    currentParent.mockResolvedValue(parentAPin);
    await expect(keepForPrivatePrintAction(form(notice))).rejects.toBeInstanceOf(Redirected);
    expect(JSON.stringify(log.mock.calls)).not.toContain("book-a");
    expect(JSON.stringify(log.mock.calls)).not.toContain("page-child");
  });
});
