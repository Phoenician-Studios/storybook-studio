import type { SystemActor } from "@storybook-studio/policy";
import { AccessDeniedError, BookPdfBlockedError, createDatabase, recordBookPdfFailure, saveBookPdf, startBookPdfRender, type D1Client } from "@storybook-studio/db/access";
import type { JobContext } from "../consumer";
import type { BookPdfJob } from "../messages";
import { PrintLayoutError } from "../print/html";
import { preflight } from "../print/preflight";
import type { PdfRenderer } from "../print/renderer";
import { buildScreenDocument } from "../print/screen";
import type { Env } from "../runtime";

// The parent's screen PDF of an approved book (SS-104): one
// `print-render.book-pdf` message per PDF the parent asked for, on the
// print-render queue (the same browser and the same limits as print). The
// job acts as the `print` system actor (`printJob.render` only, while the
// family has VPC), built here, never from the message. Flow:
//
// 1. `startBookPdfRender` re-checks the gate on the server (approved or
//    printed, no holding flag, no review hold, the book unchanged since the
//    parent asked) and loads the book. A blocked PDF is acked with a reason
//    code: the parent's screen shows it can't be made, and they can ask again.
// 2. `buildScreenDocument` (src/print/screen.ts) lays it out from
//    packages/book-layout, as print does; one browser renders it.
// 3. A light preflight (pdf-lib): page count, page size, fonts embedded.
//    Words that don't fit or pictures that didn't decode fail it too.
//    A failure marks the PDF failed and alerts.
// 4. `saveBookPdf` stores it in R2 under `export/` and marks it ready,
//    re-checking the gate in the same write.
//
// Transient failures (Browser Rendering's allowance used up, R2 or D1 down)
// throw, so the message retries and then dead-letters, which alerts. Logs
// carry IDs, reason codes and error class names only.

/** The print renderer as the policy sees it. Built here, never from a message. */
const printActor: SystemActor = { kind: "system", job: "print" };

export class BookPdfRendererUnavailableError extends Error {
  override name = "BookPdfRendererUnavailableError";
}

export async function renderBookPdf(job: BookPdfJob, ctx: JobContext, renderer: (env: Env) => PdfRenderer | null): Promise<void> {
  const access = {
    db: createDatabase(ctx.env.DB as D1Client),
    actor: printActor,
  };
  const fields = { jobId: job.jobId, bookPdfId: job.bookPdfId };
  const blocked = (error: unknown): boolean => {
    if (error instanceof BookPdfBlockedError) {
      ctx.log.log("warn", "book_pdf.blocked", {
        ...fields,
        reason: error.reason,
      });
      return true;
    }
    if (error instanceof AccessDeniedError) {
      // Retrying can't change a denial (for example, the family withdrew consent): ack it, and alert.
      ctx.log.log("error", "book_pdf.denied", {
        ...fields,
        reason: error.reason,
        alert: true,
      });
      return true;
    }
    return false;
  };
  const fail = async (failures: readonly string[]): Promise<void> => {
    await recordBookPdfFailure(access, job.bookPdfId);
    ctx.log.log("error", "book_pdf.failed", {
      ...fields,
      failures: failures.join(","),
      alert: true,
    });
  };

  let start;
  try {
    start = await startBookPdfRender(access, ctx.env.MEDIA, job.bookPdfId);
  } catch (error) {
    if (blocked(error)) return;
    throw error;
  }
  if (start.kind === "already_rendered") {
    ctx.log.log("info", "book_pdf.already_rendered", fields);
    return;
  }

  let doc;
  try {
    doc = buildScreenDocument(start.content);
  } catch (error) {
    if (error instanceof PrintLayoutError) return fail([`layout_${error.message}`]);
    throw error;
  }

  const pdfRenderer = renderer(ctx.env);
  if (pdfRenderer === null) throw new BookPdfRendererUnavailableError("No Browser Rendering binding");
  const [rendered] = await pdfRenderer.render([doc]);
  if (rendered === undefined) throw new BookPdfRendererUnavailableError("Renderer returned no file");
  // Words cut off or a picture missing: refuse rather than hand the parent a book with part of it gone.
  const lost = [...(rendered.overflowingBoxes > 0 ? ["text_overflow"] : []), ...(rendered.failedImages > 0 ? ["image_failed"] : [])];
  if (lost.length > 0) return fail(lost);

  const checked = await preflight(rendered.pdf, {
    pageCount: doc.pageCount,
    widthIn: doc.widthIn,
    heightIn: doc.heightIn,
    bleedIn: 0,
    wrapIn: 0,
    requiredFonts: doc.requiredFonts,
  });
  if (!checked.ok) return fail(checked.failures);

  try {
    await saveBookPdf(access, ctx.env.MEDIA, job.bookPdfId, checked.pdf);
  } catch (error) {
    if (blocked(error)) return;
    throw error;
  }
  ctx.log.log("info", "book_pdf.completed", {
    ...fields,
    pages: doc.pageCount,
    bytes: checked.pdf.byteLength,
  });
}
