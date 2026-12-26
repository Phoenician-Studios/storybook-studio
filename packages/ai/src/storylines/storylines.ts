import { createLogger, type Logger } from "@storybook-studio/observability";
import type { AiClient } from "../client";
import type { AiCallContext } from "../hooks";
import type { AiOutputLabel, AiProvenance } from "../labels";
import { maxPageIdeasWordsLength } from "../pageIdeas";
import { shouldStandDown } from "../standDown";
import { pickAngles, storylinesRequest, storylinesWords, type StorylinesPlan } from "./request";
import { checkStorylines, type Storyline } from "./storylineCheck";

// AI storylines (SS-239; product plan §3.1, owner decision 2026-12-26): at AI
// level Full, a few different plots made from the author's own main
// character, setting and kind of story. It never starts from nothing: without
// all three there is no call. The plots are offered, never page text, and
// nothing here stores or chooses one: the author does that.
//
// Every attempt goes through the one AI client: AI level, flags and quota on
// the server, moderation, and the book's AI-use log. A refused or failed call
// stops here. Before any call the words are checked locally, as for Story
// Coach: personal details or a possible sign of harm mean no call.

/** Model calls per request, at most. */
export const maxStorylinesAttempts = 2;

export interface StorylinesInput {
  /** Built by the boundary from the verified session and D1, never from the request. */
  readonly context: Omit<AiCallContext, "feature">;
  readonly plan: StorylinesPlan;
}

export type StorylinesResult =
  | { readonly kind: "storylines"; readonly storylines: readonly Storyline[]; readonly label: AiOutputLabel; readonly provenance: AiProvenance }
  /** No usable answer. */
  | { readonly kind: "none" }
  /** No main character, place or kind of story yet: no call made. */
  | { readonly kind: "needs_basics" }
  /** The plan is longer than one call takes: no call made. */
  | { readonly kind: "too_long" }
  /** The words hold personal details or something on the safety list: no call made. */
  | { readonly kind: "stood_down" };

/** Whether the author has decided enough for storylines: who, where and what kind of story. */
export function hasStoryBasics(plan: StorylinesPlan): boolean {
  return plan.character.trim() !== "" && plan.place.trim() !== "" && plan.kinds.length > 0;
}

/**
 * One request for storylines. Throws the client's typed errors
 * (`AiRefusedError`, `AiOutputBlockedError`, `AiProviderError`,
 * `AiUseLogError`) for the boundary to map to "not available right now".
 */
export async function askStorylines(client: AiClient, input: StorylinesInput, deps: { readonly logger?: Logger; readonly random?: () => number } = {}): Promise<StorylinesResult> {
  const log = deps.logger ?? createLogger(console, { component: "ai" });
  const { plan } = input;
  if (!hasStoryBasics(plan)) return { kind: "needs_basics" };
  const words = storylinesWords(plan);
  if (words.length > maxPageIdeasWordsLength) return { kind: "too_long" };
  if (shouldStandDown(words)) {
    log.log("info", "ai.storylines.stood_down", { feature: "storylines" });
    return { kind: "stood_down" };
  }

  const context: AiCallContext = { ...input.context, feature: "storylines" };
  for (let attempt = 1; attempt <= maxStorylinesAttempts; attempt++) {
    const out = await client.run(storylinesRequest(context, plan, pickAngles(deps.random ?? Math.random)));
    // Moderation dropped the answer: our fallback line isn't a storyline.
    if (out.outcome === "replaced" || out.content.kind !== "text") break;
    const check = checkStorylines(out.content.text, words);
    if (check.ok) return { kind: "storylines", storylines: check.storylines, label: out.label, provenance: out.provenance };
    log.log("warn", "ai.storylines.rejected", { feature: "storylines", reason: check.reason, attempt });
  }
  return { kind: "none" };
}
