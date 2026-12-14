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
  story_coach: "Let's think about your story another way. What would you like to happen next?",
  word_helper: "No word ideas this time. Your own words are ready to use!",
};

/** The fallback for `feature`, or null when it has none (non-text features). */
export function safeTextFallback(feature: AiFeature): string | null {
  return safeTextFallbacks[feature] ?? null;
}
