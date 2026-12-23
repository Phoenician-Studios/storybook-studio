import type { AiLabelView } from "@/components/ai/types";

// What the parent-mode writing help server action (SS-80) returns, apart from
// the action itself so the client panel can use the types without reaching
// the server modules.

/** The kinds of help (product plan §3.3b). Kept in step with packages/ai `writingHelpKinds` by a test. */
export const writingHelpKindOptions = ["structure", "rhyme", "editing"] as const;
export type WritingHelpKindOption = (typeof writingHelpKindOptions)[number];

/**
 * - `signed_out`: no verified parent session (also in kid mode).
 * - `needs_words`: no words on the page, or in the passage, yet (no AI call).
 * - `not_on_page`: the passage isn't part of the page's saved words (no AI call).
 * - `too_long`: the passage is longer than one page (no AI call).
 * - `personal_details`: the words hold personal details (no AI call).
 * - `safety_wording`: the words hold something else on the safety list, which
 *   can be harmless in a story (no AI call).
 * - `unavailable`: help can't run right now, whatever the reason (not a
 *   parent-mode book, AI level, consent, no enabled provider, rate limit, a
 *   failed or withheld call). Never says why.
 */
export type ParentWritingHelpFailure = {
  readonly ok: false;
  readonly reason: "signed_out" | "needs_words" | "not_on_page" | "too_long" | "personal_details" | "safety_wording" | "unavailable";
};

/**
 * Suggestions for the parent to read, with the label every AI output
 * carries. Empty, with `note`, when there was nothing usable (our own line).
 * Never applied to the page.
 */
export type ParentWritingHelpActionResult =
  | { readonly ok: true; readonly suggestions: readonly string[]; readonly note: string | null; readonly label: AiLabelView }
  | ParentWritingHelpFailure;
