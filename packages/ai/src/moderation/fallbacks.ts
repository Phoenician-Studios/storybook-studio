import type { AiFeature } from "../features";

// What a child sees when moderation drops an AI text output (SS-159). Fixed
// text we wrote, never model output, and never a hint of why: it must not
// tell the child (or anyone reading over their shoulder) what was flagged,
// and must not prompt them to share anything. Short, kind, readable aloud.
//
// Story Coach only asks questions (CLAUDE.md), so its fallback is a question
// about the child's own story. Features without text output have none: their
// flagged output is withheld instead.

export const safeTextFallbacks: Readonly<Partial<Record<AiFeature, string>>> = {
  // Only a question, like every coach output (SS-77): it passes `checkCoachQuestion`.
  story_coach: "What would you like to happen next in your story?",
  word_helper: "No word ideas this time. Your own words are ready to use!",
  // Parent-facing (SS-80): no suggestion, nothing to apply.
  parent_writing_help: "No suggestions this time. Your own words are unchanged.",
  // Never shown (SS-235): the helper reads it as "no draft" and the page stays as it is.
  page_draft: "No draft this time. Your own words are unchanged.",
  // Never shown (SS-238), like the page draft.
  story_draft: "No draft this time. Your own words are unchanged.",
  // Never shown (SS-234): the helper reads it as "no ideas" and the outline stays as it is.
  page_ideas: "No page ideas this time. Your own plan is ready to use!",
  // Never shown (SS-239): the helper reads it as "no storylines" and the plan stays as it is.
  storylines: "No storylines this time. Your own plan is ready to use!",
};

/** The fallback for `feature`, or null when it has none (non-text features). */
export function safeTextFallback(feature: AiFeature): string | null {
  return safeTextFallbacks[feature] ?? null;
}
