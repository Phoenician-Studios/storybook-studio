import { createLogger, type Logger } from "@storybook-studio/observability";
import type { AiClient } from "../client";
import type { AiCallContext } from "../hooks";
import type { AiOutputLabel, AiProvenance } from "../labels";
import { maxPageIdeasWordsLength } from "../pageIdeas";
import { draftStandDownReason, type DraftStandDownReason } from "../pageDraft/standDown";
import { hasDraftStart } from "../pageDraft/start";
import { checkStoryDraft, type DraftedPage } from "./draftCheck";
import { pagesToDraft, storyDraftRequest, storyDraftWords, type StoryDraftSource } from "./request";

// The story draft (SS-238; product plan §3.3b, owner decision 2026-12-26;
// children's and family books since SS-240): at AI level Full, a first draft
// of every page that has no words yet, from the author's own story plan. It
// needs enough cards in the plan, or page ideas in use (`hasDraftStart`; never a book from a prompt), and every
// answer passes `checkStoryDraft` or is asked for again. Nothing here writes
// to a page: the author changes, keeps or leaves out each one.
//
// Every attempt goes through the one AI client: AI level, flags and quota on
// the server, moderation, and the book's AI-use log. Before any
// call the words are checked locally (`draftStandDownReason`).
//
// Who may ask is decided before this runs, in the data-access layer
// (`getStoryDraftSource`, `authorizeDraft`).

/** Model calls per request, at most. */
export const maxStoryDraftAttempts = 2;

export interface StoryDraftInput {
  /** Built by the boundary from the verified session and D1, never from the request. */
  readonly context: Omit<AiCallContext, "feature">;
  readonly source: StoryDraftSource;
}

export type StoryDraftResult =
  /** Words for most or all of the empty pages, in page order. */
  | { readonly kind: "draft"; readonly pages: readonly DraftedPage[]; readonly label: AiOutputLabel; readonly provenance: AiProvenance }
  /** No usable answer. */
  | { readonly kind: "none" }
  /** Every page already has words: no call made. */
  | { readonly kind: "all_written" }
  /** Too few cards with words, and no page ideas in use: no call made. */
  | { readonly kind: "needs_plan" }
  /** The story is longer than one call takes: no call made. */
  | { readonly kind: "too_long" }
  /** The words hold personal details or something on the safety list: no call made. */
  | { readonly kind: "stood_down"; readonly reason: DraftStandDownReason };

/**
 * One request for a story draft. Throws the client's typed errors
 * (`AiRefusedError`, `AiOutputBlockedError`, `AiProviderError`,
 * `AiUseLogError`) for the boundary to map to "not available right now".
 */
export async function askStoryDraft(client: AiClient, input: StoryDraftInput, deps: { readonly logger?: Logger } = {}): Promise<StoryDraftResult> {
  const log = deps.logger ?? createLogger(console, { component: "ai" });
  const { source } = input;
  if (source.pageWords.length !== source.plan.pages.length) throw new RangeError("One entry of words per page");
  const positions = pagesToDraft(source);
  if (positions.length === 0) return { kind: "all_written" };
  if (!hasDraftStart(source.plan, source.ideas)) return { kind: "needs_plan" };
  // The ideas are left out when the story is long: the cards and the author's words matter most.
  const fitted = storyDraftWords(source).length <= maxPageIdeasWordsLength ? source : { ...source, ideas: null };
  // Without enough cards the ideas are the story, so a draft never goes ahead without them.
  if (!hasDraftStart(fitted.plan, fitted.ideas)) return { kind: "too_long" };
  const words = storyDraftWords(fitted);
  if (words.length > maxPageIdeasWordsLength) return { kind: "too_long" };
  const reason = draftStandDownReason(words, source.parentMode);
  if (reason !== null) {
    log.log("info", "ai.story_draft.stood_down", { feature: "story_draft" });
    return { kind: "stood_down", reason };
  }

  const context: AiCallContext = { ...input.context, feature: "story_draft" };
  for (let attempt = 1; attempt <= maxStoryDraftAttempts; attempt++) {
    const out = await client.run(storyDraftRequest(context, fitted));
    // Moderation dropped the answer, and our fallback line isn't a draft. One
    // page is enough to lose a whole book, so ask again: the next is moderated too.
    if (out.outcome === "replaced") continue;
    if (out.content.kind !== "text") break;
    const check = checkStoryDraft(out.content.text, positions);
    if (check.ok) return { kind: "draft", pages: check.pages, label: out.label, provenance: out.provenance };
    log.log("warn", "ai.story_draft.rejected", { feature: "story_draft", reason: check.reason, attempt });
  }
  return { kind: "none" };
}
