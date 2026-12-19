import { isTrimId, type TrimId } from "@storybook-studio/book-layout";
import {
  AccessDeniedError,
  checkBookForRelease,
  getBook,
  getBookPdf,
  getBookPreflight,
  getGrownUpPinStatus,
  type BookPdfState,
  type BookPreflightView,
  type ReleaseCheck,
  type ReleasePictureOptions,
} from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ApprovalPanel, approveErrors, sendErrors, type BookStatus } from "@/components/preview/ApprovalPanel";
import { BookPdfPanel, pdfErrors } from "@/components/preview/BookPdfPanel";
import { GrownUpPinGate } from "@/components/grownUp/GrownUpPinGate";
import { keepErrors, PersonalInfoNotices } from "@/components/preview/PersonalInfoNotices";
import { PreflightChecks } from "@/components/preview/PreflightChecks";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { bookPreviewPathFor } from "@/lib/grownUp/paths";
import { releasePictureOptions } from "@/lib/moderation/server";

export const metadata: Metadata = { title: "Print checks" };

// Per request: it depends on the session and the book.
export const dynamic = "force-dynamic";

// A book's print checks for the parent (SS-173; Preview board 9, "Print
// checks"; the full preview, cover and approval are SS-94). Behind the
// grown-up PIN: the checks are the private-print release check
// (`checkBookForRelease` as `book.approve`), which re-scans the book's words
// on the server. A personal-info notice offers "Keep it" for the printed copy
// only. The actor is the verified parent session; someone else's book and a
// missing one both show "not found".
//
// Below them, the grown-up approval (SS-96, docs/approval.md): send the book
// for approval, or approve it for the format being checked, through
// `approveBookAction`. Shown only with the PIN open, like the checks.
//
// Above them, the print checks on the layout (SS-95, `getBookPreflight`):
// page count, picture resolution, words and the edges, empty pages, for the
// format in `?trim=` (the hardcover until a format is chosen at checkout, as
// the flipbook preview does).
//
// Under the approval, once the book is approved: "Download a PDF" (SS-104,
// `getBookPdf`, `book.downloadPdf`), the parent's screen copy of the book.
const defaultTrim: TrimId = "hardcover_8_5x8_5";

export default async function BookPreviewPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ bookId: string }>;
  readonly searchParams: Promise<{
    kept?: string;
    keepError?: string;
    pinError?: string;
    approved?: string;
    approveError?: string;
    sent?: string;
    sendError?: string;
    pdfError?: string;
    trim?: string | string[];
  }>;
}) {
  const { bookId } = await params;
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const query = await searchParams;
  // The format being checked stays in the return path, so the PIN and "Keep it" come back to it.
  const here = bookPreviewPathFor(bookId, query.trim);
  if (here === null) notFound();
  const { db, media } = await getBindings();
  const ctx = { db, actor: parent };

  let title: string;
  let status: BookStatus;
  try {
    ({ title, status } = await getBook(ctx, bookId));
  } catch (error) {
    if (error instanceof AccessDeniedError) notFound();
    throw error;
  }
  const pin = await getGrownUpPinStatus(ctx, parent.familyId);
  const { kept, keepError, pinError } = query;
  const explicitTrim = isTrimId(query.trim) ? query.trim : undefined;
  const trim = explicitTrim ?? defaultTrim;

  let check: ReleaseCheck | null = null;
  let preflight: BookPreflightView | null = null;
  // SS-107: one picture rule for the release check and the PDF panel (code-review, PR #87).
  let pictureOptions: ReleasePictureOptions = {};
  if (pin.unlocked && parent.grownUpPinVerified) {
    try {
      pictureOptions = await releasePictureOptions(ctx, parent.familyId, bookId);
      check = await checkBookForRelease(ctx, bookId, "book.approve", pictureOptions);
      preflight = await getBookPreflight(ctx, media.bucket, bookId, trim);
    } catch (error) {
      // The gate closed in between: ask for the PIN again.
      if (!(error instanceof AccessDeniedError)) throw error;
      if (error.reason !== "grown_up_pin_required") notFound();
    }
  }
  // The parent's PDF (SS-104): only for an approved or printed book, with the PIN open.
  let pdf: BookPdfState | null = null;
  if (check !== null && (status === "approved" || status === "printed")) {
    try {
      pdf = await getBookPdf(ctx, media, bookId, pictureOptions);
    } catch (error) {
      // No VPC, or the gate closed in between: no PDF panel.
      if (!(error instanceof AccessDeniedError)) throw error;
    }
  }
  const pdfMessage = query.pdfError ? (pdfErrors[query.pdfError] ?? pdfErrors.failed ?? null) : null;
  const message = keepError ? (keepErrors[keepError] ?? keepErrors.failed ?? null) : null;
  const approvalMessage = query.approveError
    ? (approveErrors[query.approveError] ?? approveErrors.failed ?? null)
    : query.sendError
      ? (sendErrors[query.sendError] ?? sendErrors.failed ?? null)
      : null;

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-8 text-ink sm:px-8">
      <div className="flex flex-col gap-1.5">
        <Link href="/family" className="self-start font-strong text-teal">
          Back to your family
        </Link>
        <h1 className="text-[32px] font-semibold">Print checks</h1>
        <p className="leading-relaxed text-ink-muted">{title}</p>
      </div>

      {query.approved ? (
        <p role="status" className="rounded-card border border-line bg-white p-4 leading-relaxed">
          Approved for print.
        </p>
      ) : null}
      {query.sent ? (
        <p role="status" className="rounded-card border border-line bg-white p-4 leading-relaxed">
          Sent for approval.
        </p>
      ) : null}
      {kept ? (
        <p role="status" className="rounded-card border border-line bg-white p-4 leading-relaxed">
          Kept for your printed copy.
        </p>
      ) : null}
      <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
        {message ?? ""}
      </p>

      {preflight !== null ? <PreflightChecks result={preflight.result} product={preflight.product} /> : null}

      {check === null ? (
        <GrownUpPinGate status={pin} next={here} purpose="see this book’s print checks" error={pinError} id="preview-pin" />
      ) : (
        <section aria-labelledby="checks-h" className="flex flex-col gap-4 rounded-card border border-line bg-white p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="checks-h" className="text-[22px] font-semibold">
              Things to look at
            </h2>
            <span className="text-sm font-strong text-ink-muted">
              {check.cleared && preflight?.result.approvable !== false ? "Ready for a grown-up to approve for print" : "Not ready to print yet"}
            </span>
          </div>
          {check.personalInfo.length === 0 && check.changesRequested.length === 0 && !check.otherReview ? (
            <p className="leading-relaxed">Nothing to look at in the words.</p>
          ) : null}
          <PersonalInfoNotices bookId={bookId} spots={check.personalInfo} trim={explicitTrim} />
          {check.changesRequested.length > 0 ? (
            <p className="leading-relaxed">Our team asked for a change in this book. Have a look at the pages they named.</p>
          ) : null}
          {check.otherReview ? <p className="leading-relaxed">Part of this book is being checked by our team. We’ll let you know when it’s ready.</p> : null}
        </section>
      )}

      {check !== null && preflight !== null ? (
        <ApprovalPanel
          bookId={bookId}
          status={status}
          trim={trim}
          explicitTrim={explicitTrim}
          ready={check.cleared && preflight.result.approvable}
          printedPages={preflight.result.printedPages}
          error={approvalMessage}
        />
      ) : null}

      {pdf !== null ? <BookPdfPanel bookId={bookId} state={pdf} error={pdfMessage} /> : null}
    </main>
  );
}
