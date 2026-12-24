import { createLogger, type Logger } from "@storybook-studio/observability";
import type { AiClient } from "../client";
import type { AiCallContext } from "../hooks";
import type { AiOutputLabel, AiProvenance } from "../labels";
import { shouldStandDown } from "../standDown";
import { checkPageIdeas, type PageIdeas } from "./ideaCheck";
import { pageIdeasRequest, pageIdeasWords, type PageIdeasPlan } from "./request";

// The AI page plan (SS-234; product plan §3.1 and §3.3b, owner decision
// 2026-12-24): at AI level Full, one connected idea per page from the
// author's own story plan. It starts only from a plan with enough of their
// own cards in it, offers ideas (never page text), and every answer passes
// `checkPageIdeas` or is asked for again. Nothing here stores or chooses
// anything: the author does that.
//
// Every attempt goes through the one AI client: AI level, flags and quota on
// the server, moderation, and the book's AI-use log. A refused or failed
// call stops here. Before any call the words are checked locally, as for
// Story Coach: personal details or a possible sign of harm mean no call.

/** Model calls per request, at most. */
export const maxPageIdeasAttempts = 2;

/** Cards with words a plan needs before AI may work from it: enough for a story, so this is never a book from a prompt. */
export const minPageIdeasCards = 3;

/** The longest plan the client takes (`childInputSchema`). */
export const maxPageIdeasWordsLength = 5000;

export interface PageIdeasInput {
  /** Built by the boundary from the verified session and D1, never from the request. */
  readonly context: Omit<AiCallContext, "feature">;
  readonly plan: PageIdeasPlan;
}

export type PageIdeasResult =
  | { readonly kind: "ideas"; readonly ideas: PageIdeas; readonly label: AiOutputLabel; readonly provenance: AiProvenance }
  /** No usable answer. */
  | { readonly kind: "none" }
  /** Too few cards with words: no call made. */
  | { readonly kind: "needs_plan" }
  /** The plan is longer than one call takes: no call made. */
  | { readonly kind: "too_long" }
  /** The words hold personal details or something on the safety list: no call made. */
  | { readonly kind: "stood_down" };

/** Whether a plan has enough of the author's own cards for AI to work from. */
export function hasEnoughPlan(plan: PageIdeasPlan): boolean {
  return plan.pages.filter((page) => page.card !== null && page.card.trim() !== "").length >= minPageIdeasCards;
}

/**
 * One request for page ideas. Throws the client's typed errors
 * (`AiRefusedError`, `AiOutputBlockedError`, `AiProviderError`,
 * `AiUseLogError`) for the boundary to map to "not available right now".
 */
export async function askPageIdeas(client: AiClient, input: PageIdeasInput, deps: { readonly logger?: Logger } = {}): Promise<PageIdeasResult> {
  const log = deps.logger ?? createLogger(console, { component: "ai" });
  const { plan } = input;
  if (!hasEnoughPlan(plan)) return { kind: "needs_plan" };
  const words = pageIdeasWords(plan);
  if (words.length > maxPageIdeasWordsLength) return { kind: "too_long" };
  if (shouldStandDown(words)) {
    log.log("info", "ai.page_ideas.stood_down", { feature: "page_ideas" });
    return { kind: "stood_down" };
  }

  const context: AiCallContext = { ...input.context, feature: "page_ideas" };
  for (let attempt = 1; attempt <= maxPageIdeasAttempts; attempt++) {
    const out = await client.run(pageIdeasRequest(context, plan));
    // Moderation dropped the answer: our fallback line isn't a page plan.
    if (out.outcome === "replaced" || out.content.kind !== "text") break;
    const check = checkPageIdeas(out.content.text, plan.pages.length);
    if (check.ok) return { kind: "ideas", ideas: check.ideas, label: out.label, provenance: out.provenance };
    log.log("warn", "ai.page_ideas.rejected", { feature: "page_ideas", reason: check.reason, attempt });
  }
  return { kind: "none" };
}
