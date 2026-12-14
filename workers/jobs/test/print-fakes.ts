import { PDFDict, PDFDocument, PDFName, StandardFonts, type PDFPage } from "pdf-lib";
import type { PdfDocument, PdfRenderer, RenderedPdf } from "../src/print/renderer";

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
  /**
   * Embedded fonts to put on the first page, by PDF name, as Chromium names
   * subset fonts. Defaults to the theme fonts; `[]` models a browser that
   * fell back to other fonts (with `fallbackFont`).
   */
  readonly fontNames?: readonly string[];
  /** Also embed a fallback font (as a browser without the theme fonts would). */
  readonly fallbackFont?: boolean;
  /** Report this many text boxes that didn't fit, in every document (as the browser measures them). */
  readonly overflowingBoxes?: number;
  /**
   * Pictures that failed to decode, per document by index (0: interior, 1: cover), as the browser
   * reports them. Otherwise, any picture whose bytes aren't a real image (no PNG or JPEG signature)
   * counts as failed, as Chromium would find.
   */
  readonly failedImages?: readonly number[];
  /** Throw instead of rendering (Browser Rendering down or out of minutes). */
  readonly fail?: Error;
}

export interface FakeRenderer extends PdfRenderer {
  readonly calls: (readonly PdfDocument[])[];
}

/** The theme fonts as Chromium names its embedded subsets. */
export const themeFontNames = ["ABCDEF+Fredoka-Medium", "BCDEFG+Fredoka-SemiBold", "CDEFGH+AtkinsonHyperlegible-Regular", "DEFGHI+AtkinsonHyperlegible-Bold"] as const;

/** Draw with a font marked as embedded under `name` (a descriptor with a FontFile2 stream). */
async function drawEmbedded(pdf: PDFDocument, page: PDFPage, name: string): Promise<void> {
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText("Synthetic", { x: 20, y: 40, size: 12, font });
  await font.embed();
  const ctx = pdf.context;
  const fontFile = ctx.register(ctx.stream(new Uint8Array([0, 1, 0, 0])));
  const descriptor = ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: name, FontFile2: fontFile }));
  const dict = ctx.lookup(font.ref, PDFDict);
  dict.set(PDFName.of("BaseFont"), PDFName.of(name));
  dict.set(PDFName.of("FontDescriptor"), descriptor);
}

/** Inline pictures whose bytes don't start like a PNG or JPEG: what a browser would fail to decode. */
export function undecodableImagesOf(html: string): number {
  const sources = [...html.matchAll(/<img[^>]*src="data:image\/[a-z]+;base64,([A-Za-z0-9+/=]*)"/g)].map((m) => m[1] ?? "");
  return sources.filter((b64) => {
    const bytes = Buffer.from(b64, "base64");
    const png = bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const jpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    return !png && !jpeg;
  }).length;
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
      const out: RenderedPdf[] = [];
      for (const [index, doc] of documents.entries()) {
        const pdf = await PDFDocument.create();
        const font = options.unembeddedFont ? await pdf.embedFont(StandardFonts.Helvetica) : null;
        let pages = pageCountOf(doc.html);
        if (options.dropLastPage) pages -= 1;
        for (let i = 0; i < pages; i++) {
          const page = pdf.addPage([(doc.widthIn + (options.widthErrorIn ?? 0)) * 72, doc.heightIn * 72]);
          if (font) page.drawText("Synthetic", { x: 20, y: 20, size: 12, font });
          if (i === 0) {
            for (const name of options.fontNames ?? themeFontNames) await drawEmbedded(pdf, page, name);
            if (options.fallbackFont) await drawEmbedded(pdf, page, "EFGHIJ+DejaVuSans");
          }
        }
        out.push({
          pdf: await pdf.save(),
          overflowingBoxes: options.overflowingBoxes ?? 0,
          failedImages: options.failedImages?.[index] ?? undecodableImagesOf(doc.html),
        });
      }
      return out;
    },
  };
}
