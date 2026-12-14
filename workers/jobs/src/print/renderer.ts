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

export interface PdfRenderer {
  /** Render each document to a PDF, in order. One browser session for all of them. */
  render(documents: readonly PdfDocument[]): Promise<Uint8Array[]>;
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
        const pdfs: Uint8Array[] = [];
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
            const pdf = await page.pdf({
              width: `${doc.widthIn}in`,
              height: `${doc.heightIn}in`,
              printBackground: true,
              preferCSSPageSize: true,
              margin: { top: 0, right: 0, bottom: 0, left: 0 },
              timeout: pageTimeoutMs,
            });
            pdfs.push(new Uint8Array(pdf));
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
