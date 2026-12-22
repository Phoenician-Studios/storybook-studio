import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the approval gate's server actions (SS-96). The
// actor always comes from the verified session, never from the form; the
// form names only the book, the format and the "looked through" box. The
// data-access layer refuses another family, a co-author, staff, a missing VPC
// and a closed grown-up PIN gate (packages/db/test/access/approvalGate.authz.test.ts);
// here we check the actions pass the session's actor, map each refusal to a
// safe outcome and never log the book. Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const submitBookForReview = vi.fn();
const approveBook = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
const media = { bucket: { synthetic: "bucket" } };
const releasePictureOptions = vi.fn<(...args: unknown[]) => Promise<object>>(async () => ({}));
vi.mock("@/lib/moderation/server", () => ({ releasePictureOptions: (...args: unknown[]) => releasePictureOptions(...args) }));
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, media, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  submitBookForReview: (...args: unknown[]) => submitBookForReview(...args),
  approveBook: (...args: unknown[]) => approveBook(...args),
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

const { AccessDeniedError, BookChangedError, BookNeedsReviewError, BookNotPrintReadyError, InvalidInputError, NotedPicturesNotSeenError } = await import("@storybook-studio/db/access");
const { approveBookAction, sendForApprovalAction } = await import("./approvalActions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const parentAPin = { ...parentA, grownUpPinVerified: true } as const;
const parentC = { kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: true } as const;

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}
const approval = { bookId: "book-a", trim: "hardcover_8_5x8_5", looked: "yes" };

beforeEach(() => {
  for (const fn of [currentChild, currentParent, submitBookForReview, approveBook, log]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
  submitBookForReview.mockResolvedValue({ status: "review" });
  approveBook.mockResolvedValue({ status: "approved" });
});

describe("sendForApprovalAction", () => {
  it("allowed: the kid-mode child sends their book from the flipbook, as the session's child", async () => {
    currentChild.mockResolvedValue(childA);
    await expect(sendForApprovalAction(form({ bookId: "book-a", from: "flipbook", familyId: "fam-z" }))).rejects.toEqual(new Redirected("/books/book-a/flipbook?sent=1"));
    expect(submitBookForReview).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
  });

  it("allowed: the parent sends it from the print checks, back to the format being checked", async () => {
    currentParent.mockResolvedValue(parentA);
    await expect(sendForApprovalAction(form({ bookId: "book-a", from: "preview", trim: "softcover_8x8" }))).rejects.toEqual(
      new Redirected("/books/book-a/preview?trim=softcover_8x8&sent=1"),
    );
    expect(submitBookForReview).toHaveBeenCalledWith({ db, actor: parentA }, "book-a");
  });

  it("denied: no session goes to kid sign-in (flipbook) or sign-in (print checks), and nothing is sent", async () => {
    await expect(sendForApprovalAction(form({ bookId: "book-a", from: "flipbook" }))).rejects.toEqual(new Redirected("/kids"));
    await expect(sendForApprovalAction(form({ bookId: "book-a", from: "preview" }))).rejects.toEqual(new Redirected("/sign-in"));
    expect(submitBookForReview).not.toHaveBeenCalled();
  });

  it("denied: another family's book (cross-family), a co-author or a book that isn't theirs looks like a missing one", async () => {
    currentParent.mockResolvedValue(parentC);
    for (const reason of ["outside_family", "co_author_not_allowed", "not_a_contributor", "not_found"] as const) {
      submitBookForReview.mockRejectedValueOnce(new AccessDeniedError(reason));
      await expect(sendForApprovalAction(form({ bookId: "book-a", from: "preview" })), reason).rejects.toEqual(new Redirected("/family"));
    }
    currentParent.mockResolvedValue(null);
    currentChild.mockResolvedValue(childA);
    submitBookForReview.mockRejectedValueOnce(new AccessDeniedError("not_a_contributor"));
    await expect(sendForApprovalAction(form({ bookId: "book-b", from: "flipbook" }))).rejects.toEqual(new Redirected("/kids"));
  });

  it("a printed book says so", async () => {
    currentChild.mockResolvedValue(childA);
    submitBookForReview.mockRejectedValueOnce(new InvalidInputError("status"));
    await expect(sendForApprovalAction(form({ bookId: "book-a", from: "flipbook" }))).rejects.toEqual(new Redirected("/books/book-a/flipbook?sendError=printed"));
  });

  it("an unsafe book ID never becomes a redirect or reaches the data layer", async () => {
    currentChild.mockResolvedValue(childA);
    await expect(sendForApprovalAction(form({ bookId: "../../evil.example", from: "flipbook" }))).rejects.toEqual(new Redirected("/kids"));
    await expect(sendForApprovalAction(form({ bookId: "../../evil.example", from: "preview" }))).rejects.toEqual(new Redirected("/family"));
    expect(submitBookForReview).not.toHaveBeenCalled();
  });
});

describe("approveBookAction", () => {
  it("allowed: approves as the session's parent for the format checked, whatever IDs the form adds", async () => {
    currentParent.mockResolvedValue(parentAPin);
    await expect(approveBookAction(form({ ...approval, familyId: "fam-z", parentUserId: "parent-z" }))).rejects.toEqual(
      new Redirected("/books/book-a/preview?trim=hardcover_8_5x8_5&art=0&approved=1"),
    );
    expect(approveBook).toHaveBeenCalledWith({ db, actor: parentAPin }, media.bucket, "book-a", "hardcover_8_5x8_5", { originalArt: false, seenNotedPictures: [] });
    // SS-107: the picture rule comes from the session parent's family, never the form.
    expect(releasePictureOptions).toHaveBeenCalledWith({ db, actor: parentAPin }, parentAPin.familyId, "book-a");
  });

  it("approves with the Original art spread (SS-131) only when the form says yes, and comes back to the same checks", async () => {
    currentParent.mockResolvedValue(parentAPin);
    releasePictureOptions.mockResolvedValueOnce({ picturesMustPass: true });
    await expect(approveBookAction(form({ ...approval, originalArt: "yes" }))).rejects.toEqual(
      new Redirected("/books/book-a/preview?trim=hardcover_8_5x8_5&art=1&approved=1"),
    );
    expect(approveBook).toHaveBeenLastCalledWith({ db, actor: parentAPin }, media.bucket, "book-a", "hardcover_8_5x8_5", { picturesMustPass: true, originalArt: true, seenNotedPictures: [] });

    // Anything else is no.
    approveBook.mockRejectedValueOnce(new BookNotPrintReadyError({ issues: [], passed: [], printedPages: 24, approvable: false }));
    await expect(approveBookAction(form({ ...approval, originalArt: "true" }))).rejects.toEqual(
      new Redirected("/books/book-a/preview?trim=hardcover_8_5x8_5&art=0&approveError=print_checks"),
    );
    expect(approveBook).toHaveBeenLastCalledWith({ db, actor: parentAPin }, media.bucket, "book-a", "hardcover_8_5x8_5", { originalArt: false, seenNotedPictures: [] });
  });

  it("passes on the noted pictures the page showed (SS-205), and asks again when the book has another", async () => {
    currentParent.mockResolvedValue(parentAPin);
    const data = form(approval);
    for (const id of ["asset-1", "asset-2", "../evil"]) data.append("notedPicture", id);
    approveBook.mockRejectedValueOnce(new NotedPicturesNotSeenError());
    await expect(approveBookAction(data)).rejects.toEqual(new Redirected("/books/book-a/preview?trim=hardcover_8_5x8_5&art=0&approveError=pictures"));
    expect(approveBook).toHaveBeenLastCalledWith({ db, actor: parentAPin }, media.bucket, "book-a", "hardcover_8_5x8_5", { originalArt: false, seenNotedPictures: ["asset-1", "asset-2"] });
  });

  it("refuses without the 'looked through all the pages' box, or without a valid format, before the data layer", async () => {
    currentParent.mockResolvedValue(parentAPin);
    await expect(approveBookAction(form({ bookId: "book-a", trim: "hardcover_8_5x8_5" }))).rejects.toEqual(
      new Redirected("/books/book-a/preview?trim=hardcover_8_5x8_5&art=0&approveError=not_looked"),
    );
    await expect(approveBookAction(form({ ...approval, trim: "poster_24x36" }))).rejects.toEqual(new Redirected("/books/book-a/preview?art=0&approveError=failed"));
    expect(approveBook).not.toHaveBeenCalled();
  });

  it("denied: no parent session (no session, or a child in kid mode) goes to sign-in, and nothing is approved", async () => {
    currentChild.mockResolvedValue(childA);
    await expect(approveBookAction(form(approval))).rejects.toEqual(new Redirected("/sign-in"));
    expect(approveBook).not.toHaveBeenCalled();
    expect(currentChild).not.toHaveBeenCalled();
  });

  it("denied: without the grown-up PIN asks for it again", async () => {
    currentParent.mockResolvedValue(parentA);
    approveBook.mockRejectedValueOnce(new AccessDeniedError("grown_up_pin_required"));
    await expect(approveBookAction(form(approval))).rejects.toEqual(new Redirected("/books/book-a/preview?trim=hardcover_8_5x8_5&art=0&approveError=pin"));
  });

  it("denied: another family's book (cross-family) looks like a missing one", async () => {
    currentParent.mockResolvedValue(parentC);
    approveBook.mockRejectedValueOnce(new AccessDeniedError("outside_family"));
    await expect(approveBookAction(form(approval))).rejects.toEqual(new Redirected("/family"));
  });

  it("maps each refusal from the gate to a safe outcome", async () => {
    currentParent.mockResolvedValue(parentAPin);
    const check = { kind: "private_print", cleared: false, personalInfo: [], changesRequested: [], otherReview: true } as const;
    const preflight = { issues: [], passed: [], printedPages: 24, approvable: false } as const;
    const refusals = [
      [new InvalidInputError("status"), "status"],
      [new BookNeedsReviewError(check), "words"],
      [new BookNotPrintReadyError(preflight), "print_checks"],
      [new BookChangedError(), "changed"],
      [new Error("synthetic failure"), "failed"],
    ] as const;
    for (const [error, outcome] of refusals) {
      approveBook.mockRejectedValueOnce(error);
      await expect(approveBookAction(form(approval)), outcome).rejects.toEqual(new Redirected(`/books/book-a/preview?trim=hardcover_8_5x8_5&art=0&approveError=${outcome}`));
    }
  });

  it("an unsafe book ID never becomes a redirect or reaches the data layer", async () => {
    currentParent.mockResolvedValue(parentAPin);
    await expect(approveBookAction(form({ ...approval, bookId: "../../evil.example" }))).rejects.toEqual(new Redirected("/family"));
    expect(approveBook).not.toHaveBeenCalled();
  });

  it("never logs the book's ID or title", async () => {
    currentParent.mockResolvedValue(parentAPin);
    await expect(approveBookAction(form(approval))).rejects.toBeInstanceOf(Redirected);
    approveBook.mockRejectedValueOnce(new AccessDeniedError("outside_family"));
    await expect(approveBookAction(form(approval))).rejects.toBeInstanceOf(Redirected);
    expect(JSON.stringify(log.mock.calls)).not.toContain("book-a");
  });
});
