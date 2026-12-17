import type { AiLabelView } from "@/components/ai/types";

// What the Story Coach server action (SS-77) returns, apart from the action
// itself so the client panel can use the types without reaching the server
// modules.

/**
 * - `signed_out`: no verified session.
 * - `needs_words`: the page has no words yet, so there is nothing to ask about (no AI call was made).
 * - `unavailable`: the coach can't help right now, whatever the reason (AI level, consent,
 *   no enabled provider, rate limit, a failed or withheld call, or the coach standing down).
 *   Never says why: the child sees one friendly message.
 */
export type StoryCoachFailure = { readonly ok: false; readonly reason: "signed_out" | "needs_words" | "unavailable" };

/** One coach question, with the label every AI output carries. */
export type StoryCoachActionResult = { readonly ok: true; readonly question: { readonly text: string; readonly label: AiLabelView } } | StoryCoachFailure;
