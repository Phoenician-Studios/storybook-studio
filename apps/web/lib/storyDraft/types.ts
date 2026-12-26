import type { AiLabelView } from "@/components/ai/types";

// Story drafts (SS-238, SS-240), as the planner's client components see
// them. They never import packages/ai or the data-access layer.

export interface StoryDraftView {
  /** The AI helper label (packages/ai `aiOutputLabel`), on every draft. */
  readonly label: AiLabelView;
  /** AI demo mode (SS-199): show "Demo: synthetic data only". */
  readonly demo: boolean;
}

/** One page the helper wrote first words onto. */
export interface FilledPageView {
  readonly pageId: string;
  /** 1-based, as the author sees it. */
  readonly number: number;
  readonly words: string;
}

export type StoryDraftFailure = "signed_out" | "all_written" | "needs_plan" | "too_long" | "personal_details" | "safety_wording" | "check_words" | "no_draft" | "unavailable";

export type StoryDraftWriteResult =
  | {
      readonly ok: true;
      /** The pages that have their first words now. */
      readonly filled: readonly FilledPageView[];
      /** Pages that are still empty (1-based): no usable words came back, or they couldn't be saved. */
      readonly missing: readonly number[];
    }
  | { readonly ok: false; readonly reason: StoryDraftFailure };
