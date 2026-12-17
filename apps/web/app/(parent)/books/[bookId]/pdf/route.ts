import { abandonBookPdf, AccessDeniedError, BookPdfRateLimitedError, BookPdfUnavailableError, getBookPdf, requestBookPdf } from "@storybook-studio/db/access";
import { bookPdfJob } from "@storybook-studio/jobs/messages";
import { currentParent } from "@/lib/auth";
import { getBindings, type QueueProducer } from "@/lib/bindings";
import { bookPreviewPathFor, withQueryParam } from "@/lib/grownUp/paths";
import { errorName, serverLog } from "@/lib/log";
import { releasePictureOptions } from "@/lib/moderation/server";

// The parent's PDF of an approved book (SS-104; docs/book-pdf.md).
//
// - POST: "Make a PDF" on the book's print checks. The data-access function
//   checks the policy (the family's parent, grown-up PIN, VPC) and the gate
//   (approved, nothing holding it), queues one PDF for this version of the
//   book, and this sends its `print-render.book-pdf` message. A plain form
//   post, same origin only.
// - GET: "Download PDF". Signs a fresh 5-minute URL for the ready PDF and
//   sends the browser to it (303), so a page left open never offers a dead
//   link. The signed URL itself (./[token]/route.ts) needs the session too.
//
// The actor always comes from the verified session (a kid-mode session has
// no parent actor), never from the form. Logs reason codes and error class
// names only: never the book's title, words or the token.

export const dynamic = "force-dynamic";

interface Params {
  readonly params: Promise<{ readonly bookId: string }>;
}

function to(path: string, request: Request): Response {
  return Response.redirect(new URL(path, request.url), 303);
}

/** Back to the book's print checks, with a query flag; the family page for a book ID that can't be a path. */
function back(bookId: string, request: Request, name?: string, value?: string): Response {
  const path = bookPreviewPathFor(bookId);
  if (path === null) return to("/family", request);
  return to(name && value ? `${withQueryParam(path, name, value)}#book-pdf` : `${path}#book-pdf`, request);
}

/** Send the render message for one queued PDF: IDs only, checked against the queue's schema. */
async function send(queue: QueueProducer, bookPdfId: string): Promise<void> {
  await queue.send(bookPdfJob.parse({ v: 1, jobId: crypto.randomUUID(), enqueuedAt: new Date().toISOString(), kind: "print-render.book-pdf", bookPdfId }));
}

export async function POST(request: Request, { params }: Params): Promise<Response> {
  // A cross-site form can't start a render (the session cookie is SameSite too).
  if (request.headers.get("origin") !== new URL(request.url).origin) return new Response("Forbidden", { status: 403 });
  const { bookId } = await params;
  const parent = await currentParent();
  if (!parent) return to("/sign-in", request);
  if (bookPreviewPathFor(bookId) === null) return to("/family", request);
  const { db, media, printRenderQueue } = await getBindings();
  try {
    const ctx = { db, actor: parent };
    const result = await requestBookPdf(ctx, media.bucket, bookId, Date.now(), await releasePictureOptions(ctx, parent.familyId, bookId));
    if (result.kind === "queued") {
      if (printRenderQueue === undefined) {
        serverLog.log("error", "book_pdf.queue_missing", { alert: true });
        await abandonBookPdf(ctx, bookId, result.bookPdfId);
        return back(bookId, request, "pdfError", "failed");
      }
      // A PDF whose message never went out is marked failed at once, so asking again works.
      await send(printRenderQueue, result.bookPdfId).catch(async (error: unknown) => {
        await abandonBookPdf(ctx, bookId, result.bookPdfId);
        throw error;
      });
      serverLog.log("info", "book_pdf.requested", {});
    }
    return back(bookId, request);
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "book_pdf.request_refused", {
        error: errorName(error),
        reason: error.reason,
      });
      if (error.reason === "grown_up_pin_required") return back(bookId, request, "pdfError", "pin");
      return to("/family", request);
    }
    if (error instanceof BookPdfUnavailableError) return back(bookId, request, "pdfError", "unavailable");
    if (error instanceof BookPdfRateLimitedError) return back(bookId, request, "pdfError", "rate_limited");
    serverLog.log("error", "book_pdf.request_failed", {
      error: errorName(error),
      alert: true,
    });
    return back(bookId, request, "pdfError", "failed");
  }
}

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { bookId } = await params;
  const parent = await currentParent();
  if (!parent) return to("/sign-in", request);
  if (bookPreviewPathFor(bookId) === null) return to("/family", request);
  try {
    const { db, media } = await getBindings();
    const ctx = { db, actor: parent };
    const state = await getBookPdf(ctx, media, bookId, await releasePictureOptions(ctx, parent.familyId, bookId));
    if (state.kind === "ready") return to(state.url, request);
    return back(bookId, request);
  } catch (error) {
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "book_pdf.link_refused", {
        error: errorName(error),
        reason: error.reason,
      });
      if (error.reason === "grown_up_pin_required") return back(bookId, request, "pdfError", "pin");
      return to("/family", request);
    }
    serverLog.log("error", "book_pdf.link_failed", {
      error: errorName(error),
      alert: true,
    });
    return back(bookId, request, "pdfError", "failed");
  }
}
