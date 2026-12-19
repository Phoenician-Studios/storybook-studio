import { atLeast, scanText, type TextModerationCategory } from "@storybook-studio/text-scan";
import { createLogger, type Logger } from "@storybook-studio/observability";
import type { AiClient } from "../client";
import type { AiCallContext } from "../hooks";
import { aiOutputLabel, type AiOutputLabel, type AiProvenance } from "../labels";
import { safeTextFallback } from "../moderation/fallbacks";
import { wordHelperRequest, type WordHelperKind } from "./request";
import { checkWordSuggestions, type WordSuggestion } from "./suggestionCheck";

// The word helper (SS-78; product plan §3.3b): spelling and "a stronger
// word" suggestions for words the child already wrote. It offers; it never
// applies. Each suggestion is one word for one of the child's words, and the
// page changes only when the child taps "Use" on it (the editor, then
// `recordWordHelperAccepted` in the book's AI-use log).
//
// Every model output must pass `checkWordSuggestions` (pairs of the child's
// word and one word, nothing else); one that doesn't is thrown away and
// asked for again, up to `maxWordHelperAttempts` calls, then our own fixed
// line is shown (the moderation fallback, which no model wrote).
//
// Every attempt goes through the one AI client: the AI level (Light or Full,
// on the server), the flags, the quota, moderation and the book's AI-use
// log. A refused, blocked or failed call stops here. Before any call, the
// child's words are checked locally, as for Story Coach: personal
// information or a possible sign of harm means no call.

/** Model calls per tap, at most: the first try and one more. */
export const maxWordHelperAttempts = 2;

const standDownCategories: ReadonlySet<TextModerationCategory> = new Set(["personal_info", "self_harm", "grooming", "sexual_content"]);

export interface WordHelperInput {
  /** Built by the boundary from the verified session and D1 (`getAiLevelForPage`'s scope), never from the request. */
  readonly context: Omit<AiCallContext, "feature">;
  readonly kind: WordHelperKind;
  /** The child's own words on the page, as saved. */
  readonly childText: string;
}

export type WordHelperResult =
  /** One to three offers to show with the label. Nothing is applied. */
  | { readonly kind: "suggestions"; readonly suggestions: readonly WordSuggestion[]; readonly label: AiOutputLabel; readonly provenance: AiProvenance }
  /** No suggestion this time: our fixed line, shown with the label. */
  | { readonly kind: "none"; readonly text: string; readonly label: AiOutputLabel }
  /** The page has no words yet: no call was made. */
  | { readonly kind: "needs_words" }
  /** The helper stood down without a call (see above). Shown like "not available right now". */
  | { readonly kind: "stood_down" };

export interface WordHelperDeps {
  readonly logger?: Logger;
}

function shouldStandDown(childText: string): boolean {
  let scan;
  try {
    scan = scanText(childText);
  } catch {
    // Too long to check: don't send what we couldn't check.
    return true;
  }
  return scan.findings.some((f) => standDownCategories.has(f.category) || atLeast(f.severity, "medium"));
}

function none(label: AiOutputLabel): WordHelperResult {
  const text = safeTextFallback("word_helper");
  if (text === null) throw new Error("The word helper has no fallback line");
  return { kind: "none", text, label };
}

/**
 * One tap on "Check my spelling" or "Find a stronger word". Throws the
 * client's typed errors (`AiRefusedError`, `AiOutputBlockedError`,
 * `AiProviderError`, `AiUseLogError`) for the boundary to map to "not
 * available right now".
 */
export async function askWordHelper(client: AiClient, input: WordHelperInput, deps: WordHelperDeps = {}): Promise<WordHelperResult> {
  const log = deps.logger ?? createLogger(console, { component: "ai" });
  const childText = input.childText.trim();
  if (childText.length === 0) return { kind: "needs_words" };
  if (shouldStandDown(childText)) {
    log.log("info", "ai.word_helper.stood_down", { feature: "word_helper" });
    return { kind: "stood_down" };
  }

  const context: AiCallContext = { ...input.context, feature: "word_helper" };
  for (let attempt = 1; attempt <= maxWordHelperAttempts; attempt++) {
    const out = await client.run(wordHelperRequest(context, input.kind, childText));
    // Moderation replaced the output with our fixed line (SS-159): show that, don't ask again.
    if (out.outcome === "replaced") return { kind: "none", text: out.content.text, label: out.label };
    if (out.content.kind !== "text") break;
    const check = checkWordSuggestions(out.content.text, childText, input.kind);
    if (check.ok) {
      if (check.suggestions.length === 0) return none(out.label);
      return { kind: "suggestions", suggestions: check.suggestions, label: out.label, provenance: out.provenance };
    }
    log.log("warn", "ai.word_helper.rejected", { feature: "word_helper", reason: check.reason, attempt });
  }

  log.log("warn", "ai.word_helper.fallback", { feature: "word_helper" });
  return none(aiOutputLabel("word_helper"));
}
