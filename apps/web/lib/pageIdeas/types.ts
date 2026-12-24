import type { AiLabelView } from "@/components/ai/types";

// AI page ideas (SS-234), as the planner's client components see them. They
// never import packages/ai or the data-access layer.

/** One idea per page, in page order; null where a page has none. */
export type PageIdeaList = readonly (string | null)[];

export interface PageIdeasState {
  /** Offered, waiting for the author's answer. */
  readonly offered: { readonly id: string; readonly ideas: PageIdeaList } | null;
  /** The ideas the author chose to use. */
  readonly chosen: PageIdeaList | null;
}

export interface PageIdeasView extends PageIdeasState {
  /** The AI helper label (packages/ai `aiOutputLabel`), on every idea. */
  readonly label: AiLabelView;
  /** Whether this person may ask for ideas now. The server checks again on every ask. */
  readonly canAsk: boolean;
  /** AI demo mode (SS-199): show "Demo: synthetic data only". */
  readonly demo: boolean;
}

export type PageIdeasFailure = "signed_out" | "needs_plan" | "too_long" | "check_words" | "no_ideas" | "unavailable";

export type PageIdeasResult = ({ readonly ok: true } & PageIdeasState) | { readonly ok: false; readonly reason: PageIdeasFailure };

export type PageIdeasChoiceInput =
  | { readonly bookId: string; readonly choice: "use"; readonly offerId: string }
  | { readonly bookId: string; readonly choice: "keep_mine" | "remove" };
