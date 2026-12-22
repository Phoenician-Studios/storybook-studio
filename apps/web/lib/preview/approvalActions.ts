"use server";

import { isTrimId } from "@storybook-studio/book-layout";
import {
  AccessDeniedError,
  approveBook,
  BookChangedError,
  BookNeedsReviewError,
  BookNotPrintReadyError,
  InvalidInputError,
  NotedPicturesNotSeenError,
  submitBookForReview,
} from "@storybook-studio/db/access";
import { redirect } from "next/navigation";
import { z } from "zod";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { bookPreviewPathFor, withQueryParam } from "@/lib/grownUp/paths";
import { errorName, serverLog } from "@/lib/log";
import { releasePictureOptions } from "@/lib/moderation/server";

// The parent approval gate's server actions (SS-96; docs/approval.md).
//
// - "Send for approval": the kid-mode child (as a contributor) or the
//   family's parent moves a book from draft to review.
// - "Approve for print": the parent, with the grown-up PIN open on this
//   session, approves a book in review for the format they checked, after
//   ticking "I've looked through all the pages", with or without the
//   "Original art" spread (SS-131) the print checks showed, and having been
//   shown the pictures moderation noted for them (SS-205).
//
// The actor always comes from the verified session, never from the form. The
// data-access functions check the policy (own family, VPC, the grown-up PIN),
// the release check, the print checks and the content revision, and write the
// audit row. Nothing here logs the book's words or title.

// The same safe characters as the print-checks path (lib/grownUp/paths.ts).
const opaqueId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const field = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
};

const flipbookPathFor = (bookId: string): string | null => (opaqueId.safeParse(bookId).success ? `/books/${bookId}/flipbook` : null);

export type SubmitActionOutcome = "sent" | "printed" | "failed" | "signed_out" | "not_found";

async function submit(bookId: string): Promise<SubmitActionOutcome> {
  const actor = (await currentChild()) ?? (await currentParent());
  if (!actor) return "signed_out";
  if (!opaqueId.safeParse(bookId).success) return "not_found";
  const { db } = await getBindings();
  try {
    await submitBookForReview({ db, actor }, bookId);
    serverLog.log("info", "approval.sent_for_review", { actor: actor.kind });
    return "sent";
  } catch (error) {
    if (error instanceof InvalidInputError) return "printed";
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "approval.send_denied", { error: errorName(error), reason: error.reason });
      return "not_found";
    }
    serverLog.log("error", "approval.send_failed", { error: errorName(error) });
    return "failed";
  }
}

/**
 * "Send for approval" (`book.submitForReview`). The form says where it was
 * pressed: the flipbook (the child or the parent) or the parent's print
 * checks, and goes back there.
 */
export async function sendForApprovalAction(formData: FormData): Promise<void> {
  const bookId = field(formData, "bookId") ?? "";
  const from = field(formData, "from") === "preview" ? "preview" : "flipbook";
  const back = from === "preview" ? bookPreviewPathFor(bookId, field(formData, "trim")) : flipbookPathFor(bookId);
  if (back === null) redirect(from === "preview" ? "/family" : "/kids");
  const outcome = await submit(bookId);
  if (outcome === "signed_out") redirect(from === "preview" ? "/sign-in" : "/kids");
  if (outcome === "not_found") redirect(from === "preview" ? "/family" : "/kids");
  redirect(outcome === "sent" ? withQueryParam(back, "sent", "1") : withQueryParam(back, "sendError", outcome));
}

export type ApproveActionOutcome = "approved" | "pin" | "not_looked" | "status" | "words" | "print_checks" | "pictures" | "changed" | "failed" | "signed_out" | "not_found";

async function approve(bookId: string, formData: FormData): Promise<ApproveActionOutcome> {
  const parent = await currentParent();
  if (!parent) return "signed_out";
  if (!opaqueId.safeParse(bookId).success) return "not_found";
  // The format the parent looked at; the print checks run again for it.
  const trim = field(formData, "trim");
  if (!isTrimId(trim)) return "failed";
  if (field(formData, "looked") !== "yes") return "not_looked";
  const originalArt = field(formData, "originalArt") === "yes";
  // The noted pictures (SS-205) the page showed. The data layer refuses if the book has any other.
  const seenNotedPictures = formData.getAll("notedPicture").filter((v): v is string => opaqueId.safeParse(v).success);
  const { db, media } = await getBindings();
  try {
    const access = { db, actor: parent };
    await approveBook(access, media.bucket, bookId, trim, { ...(await releasePictureOptions(access, parent.familyId, bookId)), originalArt, seenNotedPictures });
    serverLog.log("info", "approval.approved", { product: trim, originalArt });
    return "approved";
  } catch (error) {
    if (error instanceof InvalidInputError) return "status";
    if (error instanceof BookNeedsReviewError) return "words";
    if (error instanceof BookNotPrintReadyError) return "print_checks";
    if (error instanceof NotedPicturesNotSeenError) return "pictures";
    if (error instanceof BookChangedError) return "changed";
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "approval.approve_denied", { error: errorName(error), reason: error.reason });
      if (error.reason === "grown_up_pin_required") return "pin";
      return "not_found";
    }
    serverLog.log("error", "approval.approve_failed", { error: errorName(error) });
    return "failed";
  }
}

/**
 * "Approve for print" (`book.approve`, grown-up PIN), then back to the book's
 * print checks, with the "Original art" choice the form carried so a refusal
 * shows the same checks.
 */
export async function approveBookAction(formData: FormData): Promise<void> {
  const bookId = field(formData, "bookId") ?? "";
  const path = bookPreviewPathFor(bookId, field(formData, "trim"));
  if (path === null) redirect("/family");
  const back = withQueryParam(path, "art", field(formData, "originalArt") === "yes" ? "1" : "0");
  const outcome = await approve(bookId, formData);
  if (outcome === "signed_out") redirect("/sign-in");
  if (outcome === "not_found") redirect("/family");
  redirect(outcome === "approved" ? withQueryParam(back, "approved", "1") : withQueryParam(back, "approveError", outcome));
}
