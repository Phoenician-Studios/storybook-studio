import puppeteer, { type BrowserWorker } from "@cloudflare/puppeteer";

// The PDF renderer behind an interface (SS-97). Production uses Cloudflare
// Browser Rendering through the Workers binding (`BROWSER`); CI and unit
// tests use a fake (test/print-fakes.ts) and never call the real service.
//
// Browser Rendering on the free plan allows 10 browser-minutes a day and 3
// concurrent browsers. So: one browser per job, both documents rendered in
// it one after the other, and the browser closed in `finally` even when a
// render fails. The print-render queue's `maxConcurrency` (src/queues.ts)
// keeps at most that many jobs, and so browsers, running at once. Nothing
// here enables or needs a paid plan: when the daily allowance is used up,
// launching fails, the message retries with backoff and, after the last
// retry, lands in the DLQ, which alerts.

/** One HTML document to print, at its page size in inches. */
export interface PdfDocument {
  readonly html: string;
  readonly widthIn: number;
  readonly heightIn: number;
}

/** One rendered document. */
export interface RenderedPdf {
  readonly pdf: Uint8Array;
  /**
   * Boxes marked `data-fit` whose text didn't fit, measured in the browser
   * that printed them. More than 0 means words would be cut off: the job
   * fails preflight rather than print a book with words missing.
   */
  readonly overflowingBoxes: number;
  /**
   * Pictures that failed to load or decode (a corrupt or truncated drawing),
   * measured the same way. More than 0 means a picture would be missing from
   * the book: the job fails preflight instead.
   */
  readonly failedImages: number;
}

export interface PdfRenderer {
  /** Render each document to a PDF, in order. One browser session for all of them. */
  render(documents: readonly PdfDocument[]): Promise<RenderedPdf[]>;
}

/**
 * Counts `data-fit` boxes whose content is bigger than the box. A string, so
 * it runs in the page without DOM types here. Runs after the content loaded.
 */
export const overflowCheck = `Array.from(document.querySelectorAll("[data-fit]")).filter((e) => e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1).length`;

/** Counts `<img>` elements that didn't decode: not complete, or no natural size. Runs after the content loaded. */
export const imageCheck = `Array.from(document.images).filter((i) => !i.complete || i.naturalWidth === 0 || i.naturalHeight === 0).length`;

/** A count from the page, or "everything failed" if the page returned something else. */
function count(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : Number.MAX_SAFE_INTEGER;
}

/** The Browser Rendering binding (Workers `Fetcher`), as @cloudflare/puppeteer takes it. */
export type BrowserBinding = BrowserWorker;

/** How long one page may take to load and print. A job over this fails and retries. */
const pageTimeoutMs = 60_000;

export function createBrowserRenderer(binding: BrowserBinding): PdfRenderer {
  return {
    async render(documents) {
      // keep_alive: the shortest the service allows, so an idle browser stops spending minutes.
      const browser = await puppeteer.launch(binding, { keep_alive: 10_000 });
      try {
        const pdfs: RenderedPdf[] = [];
        for (const doc of documents) {
          const page = await browser.newPage();
          try {
            // The documents are self-contained: no scripts, and every request is refused,
            // so nothing about the book can leave through the browser.
            await page.setJavaScriptEnabled(false);
            await page.setRequestInterception(true);
            page.on("request", (request) => {
              if (request.url().startsWith("data:")) void request.continue();
              else void request.abort();
            });
            await page.setContent(doc.html, { waitUntil: "load", timeout: pageTimeoutMs });
            // Measure the text boxes. The documents have no scripts and the words are escaped, so turning
            // JavaScript on only after loading runs nothing of theirs; it lets this one check run.
            await page.setJavaScriptEnabled(true);
            // Measure with the theme fonts in place, not a fallback still waiting for them.
            await page.evaluate("document.fonts.ready.then(() => true)");
            const overflowing = count(await page.evaluate(overflowCheck));
            const failedImages = count(await page.evaluate(imageCheck));
            const pdf = await page.pdf({
              width: `${doc.widthIn}in`,
              height: `${doc.heightIn}in`,
              printBackground: true,
              preferCSSPageSize: true,
              margin: { top: 0, right: 0, bottom: 0, left: 0 },
              timeout: pageTimeoutMs,
            });
            pdfs.push({ pdf: new Uint8Array(pdf), overflowingBoxes: overflowing, failedImages });
          } finally {
            await page.close().catch(() => undefined);
          }
        }
        return pdfs;
      } finally {
        await browser.close();
      }
    },
  };
}
