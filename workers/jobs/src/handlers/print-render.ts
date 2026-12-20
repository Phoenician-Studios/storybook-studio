import type { SystemActor } from "@storybook-studio/policy";
import {
  AccessDeniedError,
  PrintRenderBlockedError,
  createDatabase,
  recordPrintPreflightFailure,
  savePrintRender,
  startPrintRender,
  type D1Client,
} from "@storybook-studio/db/access";
import type { JobContext, JobHandler } from "../consumer";
import type { PrintRenderJob } from "../messages";
import { flagsFor } from "../flags";
import { buildPrintDocuments, PrintLayoutError } from "../print/html";
import { blockingLayoutIssues } from "../print/layoutChecks";
import { printPictureRule } from "../print/pictureRule";
import { preflight, type PreflightFailure } from "../print/preflight";
import { createBrowserRenderer, type PdfRenderer } from "../print/renderer";
import { renderBookPdf } from "./book-pdf";
import type { Env } from "../runtime";

// Print rendering (SS-97): one `print-render.render` message per print job.
// The same queue carries `print-render.book-pdf`, the parent's screen PDF
// of an approved book (SS-104), handled in ./book-pdf.ts.
// The job acts as the `print` system actor (packages/policy: `printJob.render`
// only, and only while the family has VPC), built here, never from the
// message. Flow:
//
// 1. `startPrintRender` re-checks the render gate on the server (approved
//    book, no open flag such as fan art or moderation, no review or legal
//    hold; while image moderation is on for the family, every picture passed
//    it: SS-184, src/print/pictureRule.ts) and claims the job. A blocked job
//    is acked with a warning and a reason code; it stays queued for a later
//    message once the book clears. A picture moderation hasn't checked
//    (`picture_unchecked`) also alerts: nothing in the job can check it.
// 2. Both documents are built from packages/book-layout (src/print/html.ts),
//    the module the editor and the preview use, and rendered in ONE browser
//    session, closed in `finally` (src/print/renderer.ts).
// 3. Preflight with pdf-lib (page count, page sizes with bleed, embedded
//    fonts). A failure marks the job `preflight_failed` and alerts.
// 4. `savePrintRender` stores both PDFs in R2 (random keys, served only by
//    signed URLs) and marks the job `rendered`, re-checking the gate in the
//    same write. A flag that landed meanwhile stops it there.
//
// Transient failures (Browser Rendering's daily allowance used up, R2 or D1
// down) throw, so the message retries with backoff and then dead-letters,
// which alerts. Logs carry the print job ID, reason codes and error class
// names only: never story text, nicknames or file contents.

/** The print renderer as the policy sees it. Built here, never from a message. */
export const printActor: SystemActor = { kind: "system", job: "print" };

export class PrintRendererUnavailableError extends Error {
  override name = "PrintRendererUnavailableError";
}

/** The real renderer when the Worker has the Browser Rendering binding, else none (local runs, tests). */
export function rendererFor(env: Env): PdfRenderer | null {
  return env.BROWSER ? createBrowserRenderer(env.BROWSER) : null;
}

export function createPrintRenderHandler(renderer: (env: Env) => PdfRenderer | null = rendererFor): JobHandler<"print-render"> {
  return async (job, ctx) => (job.kind === "print-render.book-pdf" ? renderBookPdf(job, ctx, renderer) : renderPrintJob(job, ctx, renderer));
}

async function renderPrintJob(job: PrintRenderJob, ctx: JobContext, renderer: (env: Env) => PdfRenderer | null): Promise<void> {
  {
    const access = { db: createDatabase(ctx.env.DB as D1Client), actor: printActor };
    const fields = { jobId: job.jobId, printJobId: job.printJobId };
    const gate = { pictureRule: printPictureRule(() => flagsFor(ctx.env, ctx.log)) };
    const blocked = (error: unknown): boolean => {
      if (error instanceof PrintRenderBlockedError) {
        // An unchecked picture won't clear by itself: the parent's release check or staff must check it.
        // Error level, because that is what Workers Issues alerts on (docs/observability.md).
        if (error.reason === "picture_unchecked") ctx.log.log("error", "print.render.blocked", { ...fields, reason: error.reason, alert: true });
        else ctx.log.log("warn", "print.render.blocked", { ...fields, reason: error.reason });
        return true;
      }
      if (error instanceof AccessDeniedError) {
        // Retrying can't change a denial (for example, the family withdrew consent): ack it, and alert.
        ctx.log.log("error", "print.render.denied", { ...fields, reason: error.reason, alert: true });
        return true;
      }
      return false;
    };

    let start;
    try {
      start = await startPrintRender(access, ctx.env.MEDIA, job.printJobId, gate);
    } catch (error) {
      if (blocked(error)) return;
      throw error;
    }
    if (start.kind === "already_rendered") {
      ctx.log.log("info", "print.render.already_rendered", fields);
      return;
    }

    const failPreflight = async (failures: readonly (PreflightFailure | string)[]): Promise<void> => {
      await recordPrintPreflightFailure(access, job.printJobId);
      ctx.log.log("error", "print.preflight_failed", { ...fields, failures: failures.join(","), alert: true });
    };

    let docs;
    try {
      docs = buildPrintDocuments(start.input);
    } catch (error) {
      if (error instanceof PrintLayoutError) return failPreflight([`layout_${error.message}`]);
      throw error;
    }
    const blocking = blockingLayoutIssues(start.input, docs.spec);
    if (blocking.length > 0) return failPreflight(blocking.map((code) => `layout_${code}`));

    const pdfRenderer = renderer(ctx.env);
    if (pdfRenderer === null) throw new PrintRendererUnavailableError("No Browser Rendering binding");
    const [interiorDoc, coverDoc] = await pdfRenderer.render([docs.interior, docs.cover]);
    if (interiorDoc === undefined || coverDoc === undefined) throw new PrintRendererUnavailableError("Renderer returned too few files");
    // Words that don't fit their box would be cut off, and a picture that didn't decode would be
    // missing: refuse rather than print a book with part of it gone.
    const lost = [
      ...(interiorDoc.overflowingBoxes > 0 ? ["interior_text_overflow"] : []),
      ...(coverDoc.overflowingBoxes > 0 ? ["cover_text_overflow"] : []),
      ...(interiorDoc.failedImages > 0 ? ["interior_image_failed"] : []),
      ...(coverDoc.failedImages > 0 ? ["cover_image_failed"] : []),
    ];
    if (lost.length > 0) return failPreflight(lost);
    const interiorPdf = interiorDoc.pdf;
    const coverPdf = coverDoc.pdf;

    const spec = docs.spec;
    const interior = await preflight(interiorPdf, {
      pageCount: docs.interior.pageCount,
      widthIn: docs.interior.widthIn,
      heightIn: docs.interior.heightIn,
      bleedIn: spec.bleedIn,
      wrapIn: 0,
      requiredFonts: docs.interior.requiredFonts,
    });
    const cover = await preflight(coverPdf, { pageCount: 1, widthIn: docs.cover.widthIn, heightIn: docs.cover.heightIn, bleedIn: spec.bleedIn, wrapIn: spec.coverWrapIn, requiredFonts: docs.cover.requiredFonts });
    if (!interior.ok || !cover.ok) {
      const failures = [...(interior.ok ? [] : interior.failures.map((f) => `interior_${f}`)), ...(cover.ok ? [] : cover.failures.map((f) => `cover_${f}`))];
      return failPreflight(failures);
    }

    try {
      await savePrintRender(access, ctx.env.MEDIA, job.printJobId, { interior: interior.pdf, cover: cover.pdf }, gate);
    } catch (error) {
      if (blocked(error)) return;
      throw error;
    }
    ctx.log.log("info", "print.render.completed", {
      ...fields,
      pages: docs.interior.pageCount,
      spec: spec.id,
      interiorBytes: interior.pdf.byteLength,
      coverBytes: cover.pdf.byteLength,
    });
  }
}

export const handlePrintRender: JobHandler<"print-render"> = createPrintRenderHandler();
