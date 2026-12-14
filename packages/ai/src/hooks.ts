import type { AiFeature, AiLevel } from "./features";
import type { AiProviderId } from "./providers";

// The plug points the client calls on every request. SS-82 supplies the real
// access check, rate limiter and AI-use log (D1, through the policy layer:
// see wiring.ts, `createServerAiClient`); moderation comes with SS-83 and the
// content-safety vendor. Until then the defaults below refuse or block
// everything: nothing reaches a child unchecked.

/** Who the call is for. Built by the boundary from the verified session, never from client input. */
export interface AiCallContext {
  readonly feature: AiFeature;
  readonly familyId: string;
  /** The child the call is for, or null for a parent-authored book (parent mode). */
  readonly childProfileId: string | null;
  readonly bookId: string;
  readonly pageId: string;
}

export type AiAccessDecision =
  | { readonly allowed: true; /** The child's AI level as stored (or "full" in parent mode). */ readonly aiLevel: AiLevel }
  | { readonly allowed: false };

/**
 * SS-82 (`createAiAccessCheck`, wired by `createServerAiClient`): loads the
 * family's `ai_features` consent and the AI level from D1 (through `can()`),
 * checks the actor may act on the page and that the context names the
 * page's own family, book and acting child. The client then checks the
 * level against the feature itself too.
 */
export interface AiAccessCheck {
  authorize(context: AiCallContext): Promise<AiAccessDecision>;
}

/** One row of the per-book AI-use log: feature, page, model, time. Never content. */
export interface AiUseEntry {
  readonly feature: AiFeature;
  readonly familyId: string;
  readonly childProfileId: string | null;
  readonly bookId: string;
  readonly pageId: string;
  readonly provider: AiProviderId;
  readonly model: string;
  readonly at: Date;
}

/** SS-82 (`d1UseRecorder`): writes the entry to the book's AI-use log (kept with the book, deleted with it). */
export interface AiUseRecorder {
  record(entry: AiUseEntry): Promise<void>;
}

/** What a provider returned, read by the feature's adapter. */
export type AiOutputContent =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "image"; readonly bytes: Uint8Array; readonly contentType: string }
  | { readonly kind: "audio"; readonly bytes: Uint8Array; readonly contentType: string };

export type ModerationVerdict =
  | { readonly decision: "allow" }
  | { readonly decision: "block"; /** A fixed category name, safe to log. */ readonly category: string };

/** Checks AI output before anyone sees it (product plan §6). */
export interface AiModerator {
  moderate(output: AiOutputContent, context: AiCallContext): Promise<ModerationVerdict>;
}

/**
 * Per-family and per-child rate limits. `consume` uses `units` of the
 * family's quota and, for a child's call, the child's own, and says whether
 * the call fits. Today the boundary wires it to D1 (`consumeAiQuota` in
 * @storybook-studio/db/access, fixed one-minute windows, through the policy
 * layer); `bindingRateLimiter` (rateLimits.ts) adapts the Workers Rate
 * Limiting binding if that is ever preferred.
 */
export interface AiRateLimiter {
  consume(context: AiCallContext, units: number): Promise<boolean>;
}

/** The default when no access check is wired: no call is allowed. */
export const denyAllAccessCheck: AiAccessCheck = {
  authorize: async () => ({ allowed: false }),
};

/** Until a moderation vendor is wired: every output is blocked. */
export const blockAllModerator: AiModerator = {
  moderate: async () => ({ decision: "block", category: "no_moderator_configured" }),
};

/** The default when no AI-use log is wired: the log can't be written, so no output is released. */
export const unavailableUseRecorder: AiUseRecorder = {
  record: async () => {
    throw new Error("AI-use log not configured");
  },
};

