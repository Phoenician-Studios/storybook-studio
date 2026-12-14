import { PDFDocument, StandardFonts } from "pdf-lib";
import type { PdfDocument, PdfRenderer } from "../src/print/renderer";

// A fake PDF renderer for CI and unit tests (SS-97): never calls Browser
// Rendering. It makes one PDF page per `<section class="page` in the HTML,
// at the document's size, with pdf-lib, so preflight checks real PDFs.
// Options produce the failures preflight must catch. Synthetic output only.

export interface FakeRendererOptions {
  /** Add this many inches to every page's width (a wrong page size). */
  readonly widthErrorIn?: number;
  /** Drop the last page (a wrong page count). */
  readonly dropLastPage?: boolean;
  /** Draw text in a standard font that isn't embedded. */
  readonly unembeddedFont?: boolean;
  /** Throw instead of rendering (Browser Rendering down or out of minutes). */
  readonly fail?: Error;
}

export interface FakeRenderer extends PdfRenderer {
  readonly calls: (readonly PdfDocument[])[];
}

export function pageCountOf(html: string): number {
  return html.split('<section class="page').length - 1;
}

export function createFakeRenderer(options: FakeRendererOptions = {}): FakeRenderer {
  const calls: (readonly PdfDocument[])[] = [];
  return {
    calls,
    async render(documents) {
      calls.push(documents);
      if (options.fail) throw options.fail;
      const out: Uint8Array[] = [];
      for (const doc of documents) {
        const pdf = await PDFDocument.create();
        const font = options.unembeddedFont ? await pdf.embedFont(StandardFonts.Helvetica) : null;
        let pages = pageCountOf(doc.html);
        if (options.dropLastPage) pages -= 1;
        for (let i = 0; i < pages; i++) {
          const page = pdf.addPage([(doc.widthIn + (options.widthErrorIn ?? 0)) * 72, doc.heightIn * 72]);
          if (font) page.drawText("Synthetic", { x: 20, y: 20, size: 12, font });
        }
        out.push(await pdf.save());
      }
      return out;
    },
  };
}
