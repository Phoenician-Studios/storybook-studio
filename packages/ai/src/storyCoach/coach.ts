import { atLeast, scanText, type TextModerationCategory } from "@storybook-studio/text-scan";
import { normalizeText, tokenize } from "@storybook-studio/text-scan/normalize";
import { createLogger, type Logger } from "@storybook-studio/observability";
import type { AiClient } from "../client";
import type { AiCallContext } from "../hooks";
import { aiOutputLabel, type AiOutputLabel, type AiProvenance } from "../labels";
import { safeTextFallback } from "../moderation/fallbacks";
import { checkCoachQuestion } from "./questionCheck";
import { storyCoachNoAnswer, storyCoachRequest } from "./request";

// Story Coach, the question coach (SS-77). The child taps "Help me"; the
// coach asks one open question about their own words. It never writes for
// them: every model output must pass `checkCoachQuestion`, and one that
// doesn't (a story sentence, a "what if", more than one question) is thrown
// away and asked for again, up to `maxStoryCoachAttempts` calls. If none
// passes, the child gets our own fixed question instead (the moderation
// fallback, which no model wrote).
//
// Every attempt goes through the one AI client, so each one is checked for
// the AI level (Light or Full, on the server), the flags and the rate limits,
// moderated, and written to the book's AI-use log, before this sees it. A
// refused, blocked or failed call stops here: it is never retried around.
//
// Before any call, the child's own words are checked locally. If they hold
// personal information or something that may be a sign of distress or harm,
// the coach makes no call and quietly stands down: it never sends those words
// to a vendor and never probes (Interim legal positions SS-109). It shows no
// pop-up about it either: whether a disclosure should show the help card is
// an open decision (SS-109, SS-81).

/** Model calls per "Help me" tap, at most: the first try and two regenerations. */
export const maxStoryCoachAttempts = 3;

/**
 * Categories where any finding in the child's own words stops the coach:
 * their personal details never go to a vendor, and a possible sign of harm is
 * never coached on. Other categories stop it from medium severity up, as the
 * story-text filter holds a book (SS-106).
 */
const standDownCategories: ReadonlySet<TextModerationCategory> = new Set(["personal_info", "self_harm", "grooming", "sexual_content"]);

export interface StoryCoachInput {
  /** Built by the boundary from the verified session and D1 (`getAiLevelForPage`'s scope), never from the request. */
  readonly context: Omit<AiCallContext, "feature">;
  /** The child's own words on the page, as saved. */
  readonly childText: string;
}

export type StoryCoachResult =
  /** A question to show with its label. `provenance` is null when it is our own fallback question. */
  | { readonly kind: "question"; readonly text: string; readonly label: AiOutputLabel; readonly provenance: AiProvenance | null }
  /** The page has no words yet: nothing to start from, so no call was made. */
  | { readonly kind: "needs_words" }
  /** The coach stood down without a call (see above). Shown to the child like "not available right now". */
  | { readonly kind: "stood_down" };

export interface StoryCoachDeps {
  readonly logger?: Logger;
}

/**
 * Wording in the child's own words that may be a sign of a secret kept with
 * an adult or of feeling hopeless, which the shared word list doesn't flag
 * on its own (red team, SS-81). The coach only: it stands down (no call, no
 * probing, SS-109) and the book isn't held for it. Whether the story-text
 * filters (SS-106) should flag these too is a child-safety decision left
 * open in SS-81. Lowercase words, apostrophes dropped, matched as whole-word
 * runs.
 */
export const coachStandDownPhrases: readonly (readonly string[])[] = [
  ["little", "secret"],
  ["not", "to", "tell", "anyone"],
  ["not", "tell", "anyone"],
  ["never", "tell", "anyone"],
  ["not", "to", "tell", "anybody"],
  ["nobody", "would", "miss"],
  ["no", "one", "would", "miss"],
  ["better", "off", "without", "me"],
  ["better", "off", "without", "her"],
  ["better", "off", "without", "him"],
];

function hasStandDownPhrase(childText: string): boolean {
  const words = tokenize(normalizeText(childText)).map((t) => t.lower);
  // Short phrases over the page's words: a linear walk times a handful of words.
  for (let i = 0; i < words.length; i++) {
    if (coachStandDownPhrases.some((phrase) => phrase.every((word, j) => words[i + j] === word))) return true;
  }
  return false;
}

function shouldStandDown(childText: string): boolean {
  let scan;
  try {
    scan = scanText(childText);
  } catch {
    // Too long to check: don't send what we couldn't check.
    return true;
  }
  return scan.findings.some((f) => standDownCategories.has(f.category) || atLeast(f.severity, "medium")) || hasStandDownPhrase(childText);
}

/**
 * One "Help me" tap: ask the coach for a question about the child's words.
 * Throws the client's typed errors (`AiRefusedError`, `AiOutputBlockedError`,
 * `AiProviderError`, `AiUseLogError`) for the boundary to map to "the coach
 * isn't available right now".
 */
export async function askStoryCoach(client: AiClient, input: StoryCoachInput, deps: StoryCoachDeps = {}): Promise<StoryCoachResult> {
  const log = deps.logger ?? createLogger(console, { component: "ai" });
  const childText = input.childText.trim();
  if (childText.length === 0) return { kind: "needs_words" };
  if (shouldStandDown(childText)) {
    log.log("info", "ai.story_coach.stood_down", { feature: "story_coach" });
    return { kind: "stood_down" };
  }

  const context: AiCallContext = { ...input.context, feature: "story_coach" };
  for (let attempt = 1; attempt <= maxStoryCoachAttempts; attempt++) {
    const out = await client.run(storyCoachRequest(context, childText));
    // Moderation replaced the output with our fixed question (SS-159): show that, don't ask again.
    if (out.outcome === "replaced") return { kind: "question", text: out.content.text, label: out.label, provenance: null };
    if (out.content.kind !== "text") break;
    if (out.content.text === storyCoachNoAnswer) {
      // A refusal or a cut-off answer (request.ts): logged and moderated like any call, then asked again.
      log.log("warn", "ai.story_coach.rejected", { feature: "story_coach", reason: "no_answer", attempt });
      continue;
    }
    const check = checkCoachQuestion(out.content.text);
    if (check.ok) return { kind: "question", text: check.question, label: out.label, provenance: out.provenance };
    log.log("warn", "ai.story_coach.rejected", { feature: "story_coach", reason: check.reason, attempt });
  }

  log.log("warn", "ai.story_coach.fallback", { feature: "story_coach" });
  const fallback = safeTextFallback("story_coach");
  if (fallback === null) throw new Error("Story Coach has no fallback question");
  return { kind: "question", text: fallback, label: aiOutputLabel("story_coach"), provenance: null };
}
