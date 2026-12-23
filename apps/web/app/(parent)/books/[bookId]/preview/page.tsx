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
import { notFound, redirect } from "next/navigation";
import { ApprovalPanel, approveErrors, sendErrors, type BookStatus } from "@/components/preview/ApprovalPanel";
import { BookPdfPanel, pdfErrors } from "@/components/preview/BookPdfPanel";
import { GrownUpPinGate } from "@/components/grownUp/GrownUpPinGate";
import { NotedPictures } from "@/components/preview/NotedPictures";
import { keepErrors, PersonalInfoNotices } from "@/components/preview/PersonalInfoNotices";
import { PreflightChecks } from "@/components/preview/PreflightChecks";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { bookPreviewPathFor } from "@/lib/grownUp/paths";
import { imageModerationDemoOn, releasePictureOptions } from "@/lib/moderation/server";
import { loadNotedPicturesView, type NotedPictureView } from "@/lib/preview/notedPicturesView";
import { originalArtChoice } from "@/lib/preview/originalArtChoice";
import { shareLinksOpenFor } from "@/lib/share/open";
import { AiDemoNotice } from "@/components/ai/AiDemoNotice";
import { Card } from "@/components/ui/Card";
import { Notice } from "@/components/ui/Notice";
import { BackLink } from "@/components/ui/BackLink";
import { TextLink } from "@/components/ui/TextLink";
import { PageHero } from "@/components/parent/PageHero";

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
// The approval panel offers the "Original art" spread (SS-131) when some
// pages print an AI version: `?art=1` runs the print checks with it and the
// approval stores it; `?art=0` leaves it out. Without either, the choice
// stored at the last approval. "Keep it" and the PIN carry the choice back.
//
// Above the approval, the pictures the safety check noted for the parent
// (SS-205, docs/image-moderation.md): action or fantasy violence. The approval
// form names the ones shown here, and `approveBook` refuses any other.
//
// Under the approval, once the book is approved: "Download a PDF" (SS-104,
// `getBookPdf`, `book.downloadPdf`), the parent's screen copy of the book, and,
// while the feature is on, the way to its family share links (SS-103).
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
    art?: string | string[];
  }>;
}) {
  const { bookId } = await params;
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const query = await searchParams;
  // The format and the "Original art" choice being checked stay in the return path, so the PIN comes back to them.
  const here = bookPreviewPathFor(bookId, query.trim, query.art);
  if (here === null) notFound();
  const { db, media } = await getBindings();
  const ctx = { db, actor: parent };

  let title: string;
  let status: BookStatus;
  let storedOriginalArt: boolean;
  try {
    ({ title, status, originalArtSpread: storedOriginalArt } = await getBook(ctx, bookId));
  } catch (error) {
    if (error instanceof AccessDeniedError) notFound();
    throw error;
  }
  const pin = await getGrownUpPinStatus(ctx, parent.familyId);
  const { kept, keepError, pinError } = query;
  const explicitTrim = isTrimId(query.trim) ? query.trim : undefined;
  const trim = explicitTrim ?? defaultTrim;
  // Only a book waiting for approval can change its choice; otherwise the checks show the book as approved.
  const artChoice = () => (status === "review" ? originalArtChoice(query.art, storedOriginalArt) : storedOriginalArt);
  let originalArt = artChoice();

  let check: ReleaseCheck | null = null;
  let preflight: BookPreflightView | null = null;
  // SS-107: one picture rule for the release check and the PDF panel (code-review, PR #87).
  let pictureOptions: ReleasePictureOptions = {};
  let notedPictures: readonly NotedPictureView[] = [];
  if (pin.unlocked && parent.grownUpPinVerified) {
    try {
      pictureOptions = await releasePictureOptions(ctx, parent.familyId, bookId);
      // Checking the pictures can send an approved book back to review (one is hidden, or noted for the parent, SS-205).
      ({ status, originalArtSpread: storedOriginalArt } = await getBook(ctx, bookId));
      originalArt = artChoice();
      check = await checkBookForRelease(ctx, bookId, "book.approve", pictureOptions);
      preflight = await getBookPreflight(ctx, media.bucket, bookId, trim, { originalArt });
      notedPictures = await loadNotedPicturesView(ctx, media, bookId, originalArt);
    } catch (error) {
      // The gate closed in between: ask for the PIN again.
      if (!(error instanceof AccessDeniedError)) throw error;
      if (error.reason !== "grown_up_pin_required") notFound();
    }
  }
  // "Keep it" carries the choice back, so resolving a notice doesn't change what will be approved.
  const artBack = status === "review" ? (originalArt ? "1" : "0") : undefined;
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
  // Family share links (SS-103): only for an approved book, while the feature is on for the family.
  const shareLinksOpen = check !== null && (status === "approved" || status === "printed") && (await shareLinksOpenFor(parent.familyId));
  // SS-199: the release check sent the book's pictures to image moderation through AI demo mode.
  const demoNotice = pictureOptions.picturesMustPass === true && (await imageModerationDemoOn());
  const pdfMessage = query.pdfError ? (pdfErrors[query.pdfError] ?? pdfErrors.failed ?? null) : null;
  const message = keepError ? (keepErrors[keepError] ?? keepErrors.failed ?? null) : null;
  const approvalMessage = query.approveError
    ? (approveErrors[query.approveError] ?? approveErrors.failed ?? null)
    : query.sendError
      ? (sendErrors[query.sendError] ?? sendErrors.failed ?? null)
      : null;

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-8 text-ink sm:px-8">
      <BackLink href="/family">Back to your bookshelf</BackLink>
      <PageHero scene="checks" title="Print checks">
        {title ? <p className="font-strong">{title}</p> : null}
        <p>
          Almost a real book! We look for anything that could spoil the printed copy, such as a blurry picture or words too close to the
          edge. You have the last look, and nothing is printed or shared until you approve it.
        </p>
      </PageHero>
      {demoNotice ? <AiDemoNotice /> : null}

      {query.approved ? (
        <Notice role="status">
          Approved for print.
        </Notice>
      ) : null}
      {query.sent ? (
        <Notice role="status">
          Sent for approval.
        </Notice>
      ) : null}
      {kept ? (
        <Notice role="status">
          Kept for your printed copy.
        </Notice>
      ) : null}
      <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
        {message ?? ""}
      </p>

      {preflight !== null ? <PreflightChecks result={preflight.result} product={preflight.product} /> : null}

      {check === null ? (
        <GrownUpPinGate status={pin} next={here} purpose="see this book’s print checks" error={pinError} id="preview-pin" />
      ) : (
        <Card aria-labelledby="checks-h" gap={4}>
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
          <PersonalInfoNotices bookId={bookId} spots={check.personalInfo} trim={explicitTrim} art={artBack} />
          {check.changesRequested.length > 0 ? (
            <p className="leading-relaxed">Our team asked for a change in this book. Have a look at the pages they named.</p>
          ) : null}
          {check.otherReview ? <p className="leading-relaxed">Part of this book is being checked by our team. We’ll let you know when it’s ready.</p> : null}
        </Card>
      )}

      {check !== null ? <NotedPictures pictures={notedPictures} /> : null}

      {check !== null && preflight !== null ? (
        <ApprovalPanel
          bookId={bookId}
          status={status}
          trim={trim}
          explicitTrim={explicitTrim}
          ready={check.cleared && preflight.result.approvable}
          printedPages={preflight.result.printedPages}
          originalArt={originalArt}
          originalArtPages={preflight.originalArtPages}
          shownNotedPictures={notedPictures.flatMap((p) => (p.imageUrl === null ? [] : [p.assetId]))}
          error={approvalMessage}
        />
      ) : null}

      {pdf !== null ? <BookPdfPanel bookId={bookId} state={pdf} error={pdfMessage} /> : null}

      {shareLinksOpen ? (
        <Card aria-labelledby="share-h">
          <h2 id="share-h" className="text-[22px] font-semibold">
            Share with family
          </h2>
          <p className="leading-relaxed text-ink-muted">Make a private, view-only link to this book for a relative. It stops working by itself, and you can turn it off at any time.</p>
          <TextLink href={`/books/${encodeURIComponent(bookId)}/share`} className="self-start">
            See this book’s links
          </TextLink>
        </Card>
      ) : null}
    </main>
  );
}
