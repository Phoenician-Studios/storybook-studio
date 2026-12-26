import type { FlagEvaluator, FlagKey } from "@storybook-studio/flags";
import { createLogger, errorName, type Logger } from "@storybook-studio/observability";
import { aiLevels, type AiFeature, type AiLevel } from "./features";
import type { AiAccessCheck, AiCallContext } from "./hooks";

// The AI access check every AI endpoint uses (SS-36; SS-82 wires it and
// builds the parent's AI-level screen). Two sources, and both must allow:
//
//   1. The child's AI level, the parent's setting, read from D1 through the
//      policy layer (`getAiLevelForPage` in @storybook-studio/db/access,
//      `aiAccess.read`: VPC, ai_features consent, may change the page).
//   2. The feature flags: the global `ai-helpers` kill switch and the
//      feature's own rollout flag, evaluated on the server for the family.
//
// Flags can only turn AI off. The level returned is always the D1 level, so
// a flag can never raise a child above what their parent chose. Any failure
// (a lookup that throws, a level that isn't known, a flag that can't be
// evaluated) gives the safest outcome: no AI.
//
// The D1 read also says where the call lands (the page's book and family,
// and the acting child from the session). A call whose context names another
// family, book or child is refused (SS-82), so the flags, the rate limits and
// the AI-use log can never be keyed to someone else.

/** The flag that rolls out (or switches off) each AI helper. */
export const aiFeatureFlags: Readonly<Record<AiFeature, FlagKey>> = {
  story_coach: "ai-story-coach",
  word_helper: "ai-word-helper",
  read_aloud: "ai-read-aloud",
  magic_polish: "ai-magic-polish",
  parent_writing_help: "ai-parent-writing-help",
  page_ideas: "ai-page-ideas",
  page_draft: "ai-page-draft",
  storylines: "ai-storylines",
  // The same help for the same author, a page or a book at a time: one switch (SS-238).
  story_draft: "ai-page-draft",
  page_picture: "ai-page-picture",
};

/**
 * Features only a parent (no acting child) may use. Drafts (SS-235, SS-238) left
 * this list with SS-240: children may have them in their own books, never in a
 * parent-written one (`authorizeDraft` in packages/db).
 */
const parentOnlyFeatures: ReadonlySet<AiFeature> = new Set(["parent_writing_help"]);

/** Turns every AI helper off, for every family, when it is off. */
export const aiKillSwitchFlag: FlagKey = "ai-helpers";

export interface AiAccessCheckDeps {
  /**
   * Reads the AI level for the call from D1, through the policy layer, with
   * the scope D1 and the session give the page. The boundary wires it to
   * `getAiLevelForPage(access, { pageId })` (see wiring.ts); it throws when
   * the actor may not use AI on the page.
   */
  readonly readAiLevel: (context: AiCallContext) => Promise<AiLevelRead>;
  /** Null (no flag configuration) refuses every call. */
  readonly flags: FlagEvaluator | null;
  readonly logger?: Logger;
}

/** What the D1 read returns: the level, and where the call lands. */
export interface AiLevelRead {
  readonly aiLevel: unknown;
  readonly scope?: {
    readonly familyId: unknown;
    readonly bookId: unknown;
    readonly childProfileId: unknown;
  };
}

/** True only when D1's scope is present and names the same family, book and acting child as the call. */
function scopeMatches(read: AiLevelRead, context: AiCallContext): boolean {
  const scope = read.scope;
  if (scope === undefined || scope === null || typeof scope !== "object") return false;
  return scope.familyId === context.familyId && scope.bookId === context.bookId && scope.childProfileId === context.childProfileId;
}

function isAiLevel(value: unknown): value is AiLevel {
  return typeof value === "string" && (aiLevels as readonly string[]).includes(value);
}

export function createAiAccessCheck(deps: AiAccessCheckDeps): AiAccessCheck {
  const log = deps.logger ?? createLogger(console, { component: "ai" });
  return {
    async authorize(context) {
      const flags = deps.flags;
      if (flags === null) return { allowed: false };
      const feature = context.feature;
      // Parent-mode writing help (SS-80) is never for a child: a call made in
      // kid mode carries the acting child (and D1's scope must agree), so it
      // is refused here too, whatever the boundary did.
      if (parentOnlyFeatures.has(feature) && context.childProfileId !== null) {
        log.log("warn", "ai.access_check.child_refused", { feature });
        return { allowed: false };
      }
      const featureFlag = aiFeatureFlags[feature];
      if (featureFlag === undefined) return { allowed: false };

      let read: AiLevelRead;
      let killSwitchOn: boolean;
      let featureOn: boolean;
      try {
        [read, killSwitchOn, featureOn] = await Promise.all([
          deps.readAiLevel(context),
          flags.isEnabled(aiKillSwitchFlag, context.familyId),
          flags.isEnabled(featureFlag, context.familyId),
        ]);
      } catch (error) {
        log.log("warn", "ai.access_check.denied", { feature, error: errorName(error) });
        return { allowed: false };
      }

      if (read === null || typeof read !== "object") return { allowed: false };
      if (!scopeMatches(read, context)) {
        log.log("warn", "ai.access_check.scope_mismatch", { feature });
        return { allowed: false };
      }
      const level = read.aiLevel;
      if (!isAiLevel(level) || level === "off") return { allowed: false };
      if (killSwitchOn !== true || featureOn !== true) {
        log.log("info", "ai.access_check.flag_off", { feature });
        return { allowed: false };
      }
      return { allowed: true, aiLevel: level };
    },
  };
}
