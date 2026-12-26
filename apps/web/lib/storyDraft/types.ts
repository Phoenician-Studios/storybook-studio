import type { AiLabelView } from "@/components/ai/types";

// Story drafts (SS-238, SS-240), as the planner's client components see
// them. They never import packages/ai or the data-access layer.

export interface StoryDraftView {
  /** The AI helper label (packages/ai `aiOutputLabel`), on every draft. */
  readonly label: AiLabelView;
  /** AI demo mode (SS-199): show "Demo: synthetic data only". */
  readonly demo: boolean;
}

/** One page's drafted words. */
export interface DraftedPageView {
  readonly pageId: string;
  /** 1-based, as the author sees it. */
  readonly number: number;
  readonly words: string;
}

export type StoryDraftFailure = "signed_out" | "all_written" | "needs_plan" | "too_long" | "personal_details" | "safety_wording" | "check_words" | "no_draft" | "unavailable";

export type StoryDraftAskResult =
  | {
      readonly ok: true;
      readonly pages: readonly DraftedPageView[];
      /** Empty pages the helper gave no usable words for (1-based). */
      readonly missing: readonly number[];
      readonly label: AiLabelView;
    }
  | { readonly ok: false; readonly reason: StoryDraftFailure };

/** `added` is false when the page already had words, which stay. */
export type StoryDraftAddResult = { readonly ok: true; readonly added: boolean } | { readonly ok: false; readonly reason: "signed_out" | "failed" };
