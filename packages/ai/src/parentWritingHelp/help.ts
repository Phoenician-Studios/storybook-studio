import { atLeast, scanText, type TextModerationCategory } from "@storybook-studio/text-scan";
import { createLogger, type Logger } from "@storybook-studio/observability";
import type { AiClient } from "../client";
import type { AiCallContext } from "../hooks";
import type { AiOutputLabel, AiProvenance } from "../labels";
import { aiOutputLabel } from "../labels";
import { safeTextFallback } from "../moderation/fallbacks";
import { parentWritingHelpNoAnswer, parentWritingHelpRequest, type WritingHelpKind } from "./request";
import { checkWritingSuggestions } from "./suggestionCheck";

// Parent-mode writing help (SS-80). On a parent-authored book, the parent
// asks for structure, rhyme or editing help on one page or a passage of it.
// The help starts from the parent's own words (CLAUDE.md: every AI call
// starts from the author's own input), works on that passage only and never
// writes a book: every output must pass `checkWritingSuggestions` (a few
// short items tied to the passage), else it is asked for again, up to
// `maxWritingHelpAttempts` calls, then a fixed line of ours is shown.
//
// Suggestions are shown with the AI label and never applied: the parent
// changes their own words in the editor if they want to.
//
// Every attempt goes through the one AI client: AI level, flags and quota
// on the server, moderation, and the book's AI-use log. A refused, blocked
// or failed call stops here. Before any call, the words are checked
// locally, as for Story Coach: personal information or a possible sign of
// harm means no call (nothing personal goes to a vendor). One difference
// from the child helpers: "I love you" (the grooming list's only low-severity
// entry) doesn't stop a parent's own words (owner decision, SS-211).
//
// Who may ask (the family's parent, in a parent session, on a parent-mode
// book) is decided before this runs, in the data-access layer
// (`getParentWritingHelpSource`, `page.useParentWritingHelp`).

/** Model calls per request, at most. */
export const maxWritingHelpAttempts = 3;

/** The longest passage the help takes: one page's words. Longer is refused before any call. */
export const maxWritingHelpPassageLength = 1500;

const standDownCategories: ReadonlySet<TextModerationCategory> = new Set(["personal_info", "self_harm", "grooming", "sexual_content"]);

export interface ParentWritingHelpInput {
  /** Built by the boundary from the verified session and D1, never from the request. */
  readonly context: Omit<AiCallContext, "feature">;
  readonly kind: WritingHelpKind;
  /** The parent's own words: the page's saved text, or a passage of it (the boundary checks it is). */
  readonly passage: string;
}

export type ParentWritingHelpResult =
  /** Suggestions to show with the label. `provenance` is null for our own fallback line (no suggestions). */
  | {
      readonly kind: "suggestions";
      readonly suggestions: readonly string[];
      readonly label: AiOutputLabel;
      readonly provenance: AiProvenance | null;
    }
  /** No usable suggestion: our fixed line, shown with the label. */
  | { readonly kind: "none"; readonly text: string; readonly label: AiOutputLabel }
  /** No words to work on: no call made. */
  | { readonly kind: "needs_words" }
  /** The passage is longer than one page: no call made. */
  | { readonly kind: "too_long" }
  /** The words hold personal information or a possible sign of harm: no call made. */
  | { readonly kind: "stood_down"; readonly reason: WritingHelpStandDownReason };

/** Why no call was made: personal details, or anything else on the safety list (or words we couldn't check). */
export type WritingHelpStandDownReason = "personal_details" | "safety_wording";

export interface ParentWritingHelpDeps {
  readonly logger?: Logger;
}

/** Why a parent helper (this one, and page drafts, SS-235) must make no call on these words, or null when it may. Personal details win: that is what the parent can fix. */
export function parentStandDownReason(text: string): WritingHelpStandDownReason | null {
  let scan;
  try {
    scan = scanText(text);
  } catch {
    return "safety_wording";
  }
  const stopping = scan.findings.filter((f) => {
    if (atLeast(f.severity, "medium")) return true;
    // Below medium, grooming is only "I love you" (pinned by a test in packages/text-scan).
    return f.category !== "grooming" && standDownCategories.has(f.category);
  });
  if (stopping.length === 0) return null;
  return stopping.some((f) => f.category === "personal_info") ? "personal_details" : "safety_wording";
}

function fallback(label: AiOutputLabel): ParentWritingHelpResult {
  const text = safeTextFallback("parent_writing_help");
  if (text === null) throw new Error("Parent writing help has no fallback line");
  return { kind: "none", text, label };
}

/**
 * One request for writing help on a passage. Throws the client's typed
 * errors (`AiRefusedError`, `AiOutputBlockedError`, `AiProviderError`,
 * `AiUseLogError`) for the boundary to map to "not available right now".
 */
export async function askParentWritingHelp(client: AiClient, input: ParentWritingHelpInput, deps: ParentWritingHelpDeps = {}): Promise<ParentWritingHelpResult> {
  const log = deps.logger ?? createLogger(console, { component: "ai" });
  const passage = input.passage.trim();
  if (passage.length === 0) return { kind: "needs_words" };
  if (passage.length > maxWritingHelpPassageLength) return { kind: "too_long" };
  const reason = parentStandDownReason(passage);
  if (reason !== null) {
    log.log("info", "ai.parent_writing_help.stood_down", { feature: "parent_writing_help" });
    return { kind: "stood_down", reason };
  }

  const context: AiCallContext = { ...input.context, feature: "parent_writing_help" };
  for (let attempt = 1; attempt <= maxWritingHelpAttempts; attempt++) {
    const out = await client.run(parentWritingHelpRequest(context, input.kind, passage));
    if (out.outcome === "replaced") return { kind: "none", text: out.content.text, label: out.label };
    if (out.content.kind !== "text") break;
    if (out.content.text === parentWritingHelpNoAnswer) {
      log.log("warn", "ai.parent_writing_help.rejected", { feature: "parent_writing_help", reason: "no_answer", attempt });
      continue;
    }
    const check = checkWritingSuggestions(out.content.text, passage);
    if (check.ok) return { kind: "suggestions", suggestions: check.suggestions, label: out.label, provenance: out.provenance };
    log.log("warn", "ai.parent_writing_help.rejected", { feature: "parent_writing_help", reason: check.reason, attempt });
  }

  log.log("warn", "ai.parent_writing_help.fallback", { feature: "parent_writing_help" });
  return fallback(aiOutputLabel("parent_writing_help"));
}
