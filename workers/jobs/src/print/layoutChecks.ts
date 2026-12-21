import { imagePixelSize, preflightBook, type PreflightIssueCode, type PrintSpec } from "@storybook-studio/book-layout";
import type { PrintRenderInput } from "@storybook-studio/db/access";

/**
 * The print checks (SS-95) again, on what the renderer is about to print: the
 * same `preflightBook` the print-checks screen runs, with each picture
 * measured from its bytes. A blocking issue (a picture too small to print
 * clearly, text outside the safe area, too many pages) fails the job, even if
 * the book was approved before it appeared. Warnings were the grown-up's to
 * acknowledge before approving, so they don't stop the print.
 * Returns the blocking codes, safe to log.
 */
export function blockingLayoutIssues(input: PrintRenderInput, spec: PrintSpec): PreflightIssueCode[] {
  const result = preflightBook(
    {
      pages: input.pages.map((p) => ({
        layout: p.layout,
        text: p.text,
        // The child's drawing is placed as a whole page; an AI version is fitted to its box (html.ts).
        picture: p.picture ? { size: imagePixelSize(p.picture.bytes), placement: p.aiPicture ? "fit" : "page" } : null,
      })),
      coverPicture: input.cover.frontImage ? { size: imagePixelSize(input.cover.frontImage.bytes) } : null,
      // The "Original art" spread (SS-131): its pages in the count, each drawing at its size in the spread.
      originalArt: input.originalArt.map((o) => ({ page: o.page, size: imagePixelSize(o.picture.bytes) })),
    },
    spec,
  );
  return [...new Set(result.issues.filter((i) => i.severity === "blocking").map((i) => i.code))];
}
