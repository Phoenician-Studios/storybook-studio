import { createLogger, type Logger } from "@storybook-studio/observability";
import type { AiClient } from "../client";
import type { AiCallContext } from "../hooks";
import type { AiOutputLabel, AiProvenance } from "../labels";
import { hasEnoughPlan, maxPageIdeasWordsLength } from "../pageIdeas";
import { parentStandDownReason, type WritingHelpStandDownReason } from "../parentWritingHelp/help";
import { checkPageDraft } from "./draftCheck";
import { pageDraftRequest, pageDraftWords, type PageDraftSource } from "./request";

// The parent-mode page draft (SS-235; product plan §3.3b, owner decision
// 2026-12-24): in a parent-written book, at AI level Full, a first draft of
// one page's words from the parent's own story plan. It starts only from a
// plan with enough of their own cards in it (never a book from a prompt), and
// every answer passes `checkPageDraft` or is asked for again. Nothing here
// writes to a page: the parent edits the draft and adds it, or skips it.
//
// Every attempt goes through the one AI client: AI level, flags and quota on
// the server, moderation, and the book's AI-use log. The access check refuses
// any call carrying a child. Before any call the words are checked locally,
// at the same bar as parent writing help (SS-80, SS-211).
//
// Who may ask is decided before this runs, in the data-access layer
// (`getPageDraftSource`, `page.useParentWritingHelp`, parent mode only).

/** Model calls per request, at most. */
export const maxPageDraftAttempts = 2;

export interface PageDraftInput {
  /** Built by the boundary from the verified session and D1, never from the request. */
  readonly context: Omit<AiCallContext, "feature">;
  readonly source: PageDraftSource;
}

export type PageDraftResult =
  | { readonly kind: "draft"; readonly draft: string; readonly label: AiOutputLabel; readonly provenance: AiProvenance }
  /** No usable answer. */
  | { readonly kind: "none" }
  /** Too few cards with words: no call made. */
  | { readonly kind: "needs_plan" }
  /** The story is longer than one call takes: no call made. */
  | { readonly kind: "too_long" }
  /** The words hold personal details or something on the safety list: no call made. */
  | { readonly kind: "stood_down"; readonly reason: WritingHelpStandDownReason };

/**
 * One request for a page's draft. Throws the client's typed errors
 * (`AiRefusedError`, `AiOutputBlockedError`, `AiProviderError`,
 * `AiUseLogError`) for the boundary to map to "not available right now".
 */
export async function askPageDraft(client: AiClient, input: PageDraftInput, deps: { readonly logger?: Logger } = {}): Promise<PageDraftResult> {
  const log = deps.logger ?? createLogger(console, { component: "ai" });
  const { source } = input;
  if (source.plan.pages[source.position] === undefined) throw new RangeError("No such page in the plan");
  if (!hasEnoughPlan(source.plan)) return { kind: "needs_plan" };
  // Ideas for other pages are left out when the story is long: the cards and this page's idea matter most.
  const all = pageDraftWords(source);
  const fitted = all.length <= maxPageIdeasWordsLength ? source : { ...source, ideas: source.ideas?.map((idea, i) => (i === source.position ? idea : null)) ?? null };
  const words = pageDraftWords(fitted);
  if (words.length > maxPageIdeasWordsLength) return { kind: "too_long" };
  const reason = parentStandDownReason(words);
  if (reason !== null) {
    log.log("info", "ai.page_draft.stood_down", { feature: "page_draft" });
    return { kind: "stood_down", reason };
  }

  const context: AiCallContext = { ...input.context, feature: "page_draft" };
  for (let attempt = 1; attempt <= maxPageDraftAttempts; attempt++) {
    const out = await client.run(pageDraftRequest(context, fitted));
    // Moderation dropped the answer: our fallback line isn't a draft.
    if (out.outcome === "replaced" || out.content.kind !== "text") break;
    const check = checkPageDraft(out.content.text, source.pageWords);
    if (check.ok) return { kind: "draft", draft: check.draft, label: out.label, provenance: out.provenance };
    log.log("warn", "ai.page_draft.rejected", { feature: "page_draft", reason: check.reason, attempt });
  }
  return { kind: "none" };
}
