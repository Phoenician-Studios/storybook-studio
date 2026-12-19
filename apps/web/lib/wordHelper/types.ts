import type { AiLabelView } from "@/components/ai/types";

// What the word helper server actions (SS-78) answer, apart from the actions
// themselves so the client panel can use the types without reaching the
// server modules.

/** The two kinds of help: the same list as packages/ai `wordHelperKinds` (a test keeps them in step). */
export const wordHelperKindChoices = ["spelling", "stronger"] as const;
export type WordHelperKindChoice = (typeof wordHelperKindChoices)[number];

/** One offer: swap `from` (a word on the page) for `to`. Nothing changes until the child taps "Use". */
export interface WordSuggestionView {
  readonly from: string;
  readonly to: string;
}

/**
 * - `signed_out`: no verified session.
 * - `needs_words`: the page has no words yet (no AI call was made).
 * - `unavailable`: the helper can't help right now, whatever the reason (AI level, consent,
 *   no enabled provider, rate limit, a failed or withheld call, or the helper standing down).
 *   Never says why: the child sees one friendly message.
 */
export type WordHelperFailure = { readonly ok: false; readonly reason: "signed_out" | "needs_words" | "unavailable" };

export type WordHelperActionResult =
  /** One to three offers, with the label every AI output carries. */
  | { readonly ok: true; readonly kind: "suggestions"; readonly suggestions: readonly WordSuggestionView[]; readonly label: AiLabelView }
  /** No suggestion this time: our own fixed line, shown with the label. */
  | { readonly ok: true; readonly kind: "none"; readonly text: string; readonly label: AiLabelView }
  | WordHelperFailure;

/** Whether the tap on "Use" was logged. The word is changed only after `ok: true`. */
export type AcceptWordSuggestionResult = { readonly ok: true } | { readonly ok: false; readonly reason: "signed_out" | "unavailable" };
