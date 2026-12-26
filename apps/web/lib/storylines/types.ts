import type { AiLabelView } from "@/components/ai/types";
import type { BoardColumn } from "@/lib/planner/explorer-plan";

// AI storylines (SS-239), as the planner's client components see them. They
// never import packages/ai or the data-access layer.

/** One plot to pick from: a title, and its plot points for each part of the board. */
export interface StorylineView {
  readonly title: string;
  readonly parts: Readonly<Record<BoardColumn, readonly string[]>>;
}

export interface StorylinesView {
  /** The AI helper label (packages/ai `aiOutputLabel`), on every storyline and every card made from one. */
  readonly label: AiLabelView;
  /** Whether this person may ask for storylines now. The server checks again on every ask. */
  readonly canAsk: boolean;
  /** AI demo mode (SS-199): show "Demo: synthetic data only". */
  readonly demo: boolean;
}

export type StorylinesFailure = "signed_out" | "needs_basics" | "too_long" | "check_words" | "none" | "unavailable";

export type StorylinesResult = { readonly ok: true; readonly storylines: readonly StorylineView[] } | { readonly ok: false; readonly reason: StorylinesFailure };
