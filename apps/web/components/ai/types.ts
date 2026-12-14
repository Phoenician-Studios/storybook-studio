// What the kid screens get about AI versions (SS-86). Built on the server
// (lib/aiVersions/view.ts) with signed, short-lived image URLs; client
// components never import packages/ai or the data-access layer.

/** The label every AI output carries (packages/ai labels.ts): icon plus text, never color alone. */
export interface AiLabelView {
  /** "AI helper" */
  readonly text: string;
  /** "A computer helped with this.", shown on kid screens and read by screen readers. */
  readonly kidText: string;
}

export interface AiVersionChoiceView {
  readonly id: string;
  /** A plain name for the choice, for example "Version 1". */
  readonly name: string;
  readonly imageUrl: string;
  /** This version is in the book now, in place of the original. */
  readonly inBook: boolean;
  readonly label: AiLabelView;
}

/** A page's picture: the child's original, always kept, and the AI versions offered next to it. */
export interface PagePictureView {
  readonly pageId: string;
  readonly originalImageUrl: string | null;
  readonly versions: readonly AiVersionChoiceView[];
  /** The AI version the page shows, or null for the original. */
  readonly shownVersionId: string | null;
}
