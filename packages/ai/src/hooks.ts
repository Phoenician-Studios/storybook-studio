import type { AiFeature, AiLevel } from "./features";
import type { ModerationSeverity, TextModerationCategory } from "./moderation/categories";
import type { ImageModerationNote } from "./moderation/image/categories";
import type { AiProviderId } from "./providers";

// The plug points the client calls on every request. SS-82 supplies the real
// access check, rate limiter and AI-use log, and SS-159 the text moderator
// and the moderation-flag record (D1, through the policy layer: see
// wiring.ts, `createServerAiClient`). The defaults below refuse or block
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
  /** `imageNote`: an image that passed with a note for the parent (SS-205). */
  | { readonly decision: "allow"; readonly imageNote?: ImageModerationNote }
  /**
   * The output broke the content policy. The client drops it, records the
   * flag for the admin review queue (SS-110) and, for text, returns the safe
   * fallback instead.
   */
  | {
      readonly decision: "flag";
      readonly category: TextModerationCategory;
      readonly severity: ModerationSeverity;
      /** Which step found it, safe to log. */
      readonly source: "local" | "classifier";
    }
  /** The output couldn't be checked (no moderator for it, too long...): withheld. A fixed category name, safe to log. */
  | { readonly decision: "block"; readonly category: string };

/** The child's own input a call started from, as the client validated it. */
export type AiSourceInput = { readonly kind: "text"; readonly text: string } | { readonly kind: "drawing"; readonly assetId: string };

/**
 * Checks AI output before anyone sees it (product plan §6). `source` is the
 * child's own input the call started from: read-back's audio (SS-78) says
 * exactly those words, so they are what its moderator checks.
 */
export interface AiModerator {
  moderate(output: AiOutputContent, context: AiCallContext, source?: AiSourceInput): Promise<ModerationVerdict>;
}

/** One moderation flag for the admin review queue (SS-110): the category, feature, page and time. Never content. */
export interface AiModerationFlagEntry {
  readonly feature: AiFeature;
  readonly pageId: string;
  readonly category: TextModerationCategory;
  readonly at: Date;
}

/** SS-159 (`d1FlagRecorder`): writes the flag to `moderation_flag` (source `ai_output`). */
export interface AiFlagRecorder {
  record(entry: AiModerationFlagEntry): Promise<void>;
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

/** The fallback when no moderator is wired: every output is withheld. `createServerAiClient` wires `createTextModerator` (SS-159). */
export const blockAllModerator: AiModerator = {
  moderate: async () => ({ decision: "block", category: "no_moderator_configured" }),
};

/** The default when no AI-use log is wired: the log can't be written, so no output is released. */
export const unavailableUseRecorder: AiUseRecorder = {
  record: async () => {
    throw new Error("AI-use log not configured");
  },
};


/** The default when no flag record is wired: a flag can't be recorded, so the call fails and nothing is shown. */
export const unavailableFlagRecorder: AiFlagRecorder = {
  record: async () => {
    throw new Error("Moderation flag record not configured");
  },
};
