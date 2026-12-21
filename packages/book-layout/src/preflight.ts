import { contains, type Box } from "./box";
import { isInSafeArea, type LayoutId } from "./layouts";
import { originalArtPageLayout } from "./originalArt";
import { planInterior } from "./printPlan";
import { coverGeometry, type PrintSpec } from "./printSpec";

/**
 * Preflight (SS-95, product plan §3.5): the checks a book goes through before
 * a grown-up approves it for print, as pure functions over the layout model,
 * so the print-checks screen and the print renderer (SS-97) run the same
 * ones. Four checks:
 * - `page_count`: the printed pages (planInterior) fit the format;
 * - `picture_resolution`: every picture is at least the spec's DPI at the size
 *   it is placed, the drawings in the "Original art" spread (SS-131) included;
 * - `text_edge`: the page's words sit inside the safe area, and are printed at all;
 * - `empty_pages`: no story page is left with neither words nor a picture.
 *
 * Each issue is `blocking` (approval and printing must refuse) or a `warning`
 * (a grown-up may acknowledge it and print anyway). Issues are codes and
 * numbers only, never the child's words, so they are safe to log.
 */

export const preflightChecks = ["page_count", "picture_resolution", "text_edge", "empty_pages"] as const;
export type PreflightCheck = (typeof preflightChecks)[number];

export type PreflightSeverity = "blocking" | "warning";

export const preflightIssueCodes = [
  "too_many_pages",
  "low_resolution",
  "very_low_resolution",
  "unknown_resolution",
  "text_outside_safe_area",
  "words_not_printed",
  "empty_page",
] as const;
export type PreflightIssueCode = (typeof preflightIssueCodes)[number];

/**
 * Below this, a picture blocks approval rather than warning: it would print
 * visibly blurred or blocky. INTERIM, a product decision to confirm (and the
 * vendor's own minimum, SS-99, may replace it).
 */
export const BLOCKING_DPI = 150;

const severities: Readonly<Record<PreflightIssueCode, PreflightSeverity>> = {
  too_many_pages: "blocking",
  low_resolution: "warning",
  very_low_resolution: "blocking",
  unknown_resolution: "warning",
  text_outside_safe_area: "blocking",
  words_not_printed: "warning",
  empty_page: "warning",
};

const checkOf: Readonly<Record<PreflightIssueCode, PreflightCheck>> = {
  too_many_pages: "page_count",
  low_resolution: "picture_resolution",
  very_low_resolution: "picture_resolution",
  unknown_resolution: "picture_resolution",
  text_outside_safe_area: "text_edge",
  words_not_printed: "text_edge",
  empty_page: "empty_pages",
};

/**
 * A picture as preflight sees it: its size in pixels and how print places it.
 * - `page`: the editor's whole-page drawing (SS-73): drawn from the page's
 *   top-left bleed corner at the page's height, at least the page's width,
 *   and clipped by the picture box. It must cover the whole bleed box.
 * - `fit`: scaled to cover the box it is placed in (an AI version, the front cover).
 * `null` size: the file's size couldn't be read.
 */
export interface PreflightPicture {
  readonly size: { readonly widthPx: number; readonly heightPx: number } | null;
  readonly placement: "page" | "fit";
}

export interface PreflightStoryPage {
  readonly layout: LayoutId;
  readonly text: string;
  readonly picture: PreflightPicture | null;
}

/** A drawing in the "Original art" spread (SS-131): the original of a story page that prints an AI version. */
export interface PreflightOriginalArt {
  /** The story page it belongs to (1-based). */
  readonly page: number;
  readonly size: PreflightPicture["size"];
}

export interface PreflightInput {
  /** Story pages in print order. */
  readonly pages: readonly PreflightStoryPage[];
  /** The "Original art" spread's drawings, in order (SS-131). Empty or absent: the book has no spread. */
  readonly originalArt?: readonly PreflightOriginalArt[];
  /** The front cover picture, if there is one. Always `fit` to the front of the sheet. */
  readonly coverPicture?: { readonly size: PreflightPicture["size"] } | null;
}

export interface PreflightIssue {
  readonly check: PreflightCheck;
  readonly code: PreflightIssueCode;
  readonly severity: PreflightSeverity;
  /** The story page (1-based, as the editor numbers it), "cover", or null for the whole book. */
  readonly page: number | "cover" | null;
  /** Set when the issue is about that page's original drawing in the "Original art" spread (SS-131), not the page itself. */
  readonly part?: "original_art";
  /** The picture's resolution at its placed size, rounded down, for the resolution codes that have one. */
  readonly dpi?: number;
}

export interface PreflightResult {
  readonly issues: readonly PreflightIssue[];
  /** Checks with no issue at all. */
  readonly passed: readonly PreflightCheck[];
  /** Printed interior pages (keepsakes and blanks included). */
  readonly printedPages: number;
  /** True when nothing blocks approval: warnings only, or none. */
  readonly approvable: boolean;
}

/** Pixels per inch a picture gets when it covers `box`: the tighter of its two directions. */
export function placedDpi(size: { readonly widthPx: number; readonly heightPx: number }, box: Box): number {
  return Math.min(size.widthPx / box.width, size.heightPx / box.height);
}

/** Pixels per inch a picture gets when it is fitted whole inside `box` (the original art spread): the looser direction sets the scale. */
export function containedDpi(size: { readonly widthPx: number; readonly heightPx: number }, box: Box): number {
  return Math.max(size.widthPx / box.width, size.heightPx / box.height);
}

/** Half a pixel per inch of slack: sizes are whole pixels, rounded from inches. */
const DPI_SLACK = 0.5;

function issue(code: PreflightIssueCode, page: PreflightIssue["page"], dpi?: number, part?: PreflightIssue["part"]): PreflightIssue {
  return {
    check: checkOf[code],
    code,
    severity: severities[code],
    page,
    ...(part === undefined ? {} : { part }),
    ...(dpi === undefined ? {} : { dpi: Math.floor(dpi + 1e-9) }),
  };
}

function resolutionIssue(
  size: PreflightPicture["size"],
  box: Box,
  spec: PrintSpec,
  page: PreflightIssue["page"],
  fit: "cover" | "contain" = "cover",
  part?: PreflightIssue["part"],
): PreflightIssue | null {
  if (size === null) return issue("unknown_resolution", page, undefined, part);
  const dpi = fit === "contain" ? containedDpi(size, box) : placedDpi(size, box);
  if (dpi + DPI_SLACK >= spec.dpi) return null;
  return issue(dpi + DPI_SLACK >= BLOCKING_DPI ? "low_resolution" : "very_low_resolution", page, dpi, part);
}

/** Run every check on a book laid out for `spec`. */
export function preflightBook(input: PreflightInput, spec: PrintSpec): PreflightResult {
  const issues: PreflightIssue[] = [];
  const originalArt = input.originalArt ?? [];
  const plan = planInterior(input.pages, spec, { originalArt: originalArt.length });
  if (!plan.fits) issues.push(issue("too_many_pages", null));

  input.pages.forEach((p, i) => {
    const number = i + 1;
    // Every page of a book is laid out for the spec's trim, as print lays it out.
    const story = plan.pages.find((planned) => planned.kind === "story" && planned.storyIndex === i);
    if (story?.kind !== "story") return;
    const g = story.geometry;
    const words = p.text.trim().length > 0;
    const picture = g.picture && p.picture ? p.picture : null;

    if (picture && g.picture) {
      const box = picture.placement === "page" ? g.bleedBox : g.picture;
      const found = resolutionIssue(picture.size, box, spec, number);
      if (found) issues.push(found);
    }
    if (words) {
      if (!g.text) issues.push(issue("words_not_printed", number));
      else if (!isInSafeArea(g, g.text) || !contains(g.trimBox, g.text)) issues.push(issue("text_outside_safe_area", number));
    }
    const printsWords = words && g.text !== undefined;
    if (!printsWords && picture === null) issues.push(issue("empty_page", number));
  });

  // The original art spread (SS-131): each drawing fitted whole into its grid cell, as print places it.
  for (const planned of plan.pages) {
    if (planned.kind !== "original_art") continue;
    const layout = originalArtPageLayout(spec, planned.side, planned.items.length);
    planned.items.forEach((item, j) => {
      const drawing = originalArt[item];
      const cell = layout.cells[j];
      if (!drawing || !cell) return;
      const found = resolutionIssue(drawing.size, cell.picture, spec, drawing.page, "contain", "original_art");
      if (found) issues.push(found);
    });
  }

  if (input.coverPicture) {
    const c = coverGeometry(spec, plan.pages.length);
    // The front picture runs from the front trim to the sheet's outer edges (print's cover layout).
    const front: Box = { x: c.frontTrimBox.x, y: 0, width: c.sheetBox.width - c.frontTrimBox.x, height: c.sheetBox.height };
    const found = resolutionIssue(input.coverPicture.size, front, spec, "cover");
    if (found) issues.push(found);
  }

  const failed = new Set(issues.map((i) => i.check));
  return {
    issues,
    passed: preflightChecks.filter((c) => !failed.has(c)),
    printedPages: plan.pages.length,
    approvable: issues.every((i) => i.severity !== "blocking"),
  };
}
