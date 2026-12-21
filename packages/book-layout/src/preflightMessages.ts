import type { PreflightCheck, PreflightIssue } from "./preflight";
import type { PrintSpec } from "./printSpec";
import type { TrimId } from "./trim";

/**
 * What preflight (SS-95) says, in two voices: short, friendly words a 5 to 12
 * year old can follow (read aloud on kid screens), and plainer detail for the
 * grown-up who approves. Never the child's words or anything personal: only
 * page numbers, counts and the format.
 */
export type PreflightAudience = "kid" | "parent";

/** The print formats by name, for messages. */
export const formatNames: Readonly<Record<TrimId, string>> = {
  softcover_8x8: "8 × 8 in softcover",
  hardcover_8_5x8_5: "8.5 × 8.5 in hardcover",
};

function where(page: PreflightIssue["page"], audience: PreflightAudience, part?: PreflightIssue["part"]): string {
  // The page's own drawing in the "Original art" spread (SS-131), not the AI version the page prints.
  if (part === "original_art" && typeof page === "number") return audience === "kid" ? `Your first drawing for page ${page}` : `Original art, page ${page}`;
  if (page === "cover") return audience === "kid" ? "Your cover" : "Front cover";
  if (page === null) return audience === "kid" ? "Your book" : "The book";
  return `Page ${page}`;
}

/** The message for one issue. */
export function preflightMessage(issue: PreflightIssue, audience: PreflightAudience, spec: PrintSpec): string {
  const at = where(issue.page, audience, issue.part);
  const kid = audience === "kid";
  switch (issue.code) {
    case "too_many_pages":
      return kid
        ? "Your book has too many pages to print. Ask a grown-up to help you take some out."
        : `The book has more pages than the ${formatNames[spec.product]} can hold (${spec.pages.max} at most). Take out or merge some pages before approving.`;
    case "low_resolution":
      return kid
        ? `${at}: the picture may look a little fuzzy when it’s printed.`
        : `${at}: the picture is ${issue.dpi ?? "under"} DPI at its printed size (${spec.dpi} is best), so it may print a little soft.`;
    case "very_low_resolution":
      return kid
        ? `${at}: the picture is too small to print clearly. Try drawing it again here.`
        : `${at}: the picture is only ${issue.dpi ?? "a few"} DPI at its printed size (${spec.dpi} is best) and would print blurry. Redraw or replace it before approving.`;
    case "unknown_resolution":
      return kid ? `${at}: we couldn’t check this picture. A grown-up can take a look.` : `${at}: we couldn’t read this picture’s size, so we couldn’t check how sharp it will print.`;
    case "text_outside_safe_area":
      return kid
        ? `${at}: some words are too close to the edge and might get cut off.`
        : `${at}: words are close to the trim edge and may be cut off. Move them inward before approving.`;
    case "words_not_printed":
      return kid
        ? `${at}: this page is all picture, so your words won’t be printed. Pick a layout with words to show them.`
        : `${at}: the page has words, but its layout is all picture, so they won’t be printed.`;
    case "empty_page":
      return kid ? `${at} is empty. Add a picture or some words!` : `${at} has no words and no picture, so it will print blank.`;
  }
}

/** The line for a check that passed, for the parent's list. */
export function preflightPassedMessage(check: PreflightCheck, printedPages: number, spec: PrintSpec): string {
  switch (check) {
    case "page_count":
      return `${printedPages} pages: fits the ${formatNames[spec.product]}`;
    case "picture_resolution":
      return "Every picture is sharp enough to print";
    case "text_edge":
      return "All the words print, clear of the edges";
    case "empty_pages":
      return "No empty pages";
  }
}
