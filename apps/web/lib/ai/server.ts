import { aiDemoMode, aiHelperOpen, createServerAiClient, type AiClient, type AiFeature } from "@storybook-studio/ai";
import { consumeAiQuota, getAiLevelForPage, recordAiModerationFlag, recordAiUse, type AccessContext } from "@storybook-studio/db/access";
import { createFlagEvaluatorFromEnv, flagshipProviderFromEnv } from "@storybook-studio/flags";
import type { Actor } from "@storybook-studio/policy";
import { getBindings } from "@/lib/bindings";

// The AI client for one request (SS-82). Every AI endpoint (Story Coach,
// word helper, read-aloud, Magic Polish: SS-77, SS-78, SS-80, SS-83) gets
// its client here, so each call is checked on the server the same way:
//
//   - the AI level from D1 (`getAiLevelForPage`, through the policy layer:
//     VPC, ai_features consent, may change the page), held to the lowest
//     level of every child on the page and in the book; Off makes no model
//     call at all;
//   - the feature flags, which can only turn AI off;
//   - D1's per-family and per-child quota (`consumeAiQuota`);
//   - moderation of every output (SS-159, `createTextModerator`): a flagged
//     text output is replaced with a safe fallback and the flag recorded for
//     the admin review queue (`recordAiModerationFlag`); image output stays
//     withheld until image moderation is on (SS-107), and read-back's audio
//     is released only when the words it speaks pass (SS-78);
//   - the per-book AI-use log (`recordAiUse`), written before any output is
//     released.
//
// The actor must come from the verified session (`currentParent()` or the
// kid-mode child), never from the request. The caller builds the
// AiCallContext from that same actor and the loaded page; the access check
// refuses a context that names another family, book or child.
//
// Flags come from the Cloudflare Flagship `FLAGS` binding (SS-169). Every
// flag is off today (each is disabled in Flagship, and without the binding or
// FLAG_CONTEXT_SECRET they are off anyway), and no AI provider has signed
// terms yet (SS-116). So today every call is refused. That is the intended
// state. No moderation classifier is passed: none is signed, so the
// local checks stand alone.

/** Bind the data-access functions to this request's database and verified actor. */
export function aiDataAccessFor(access: AccessContext) {
  return {
    getAiLevelForPage: (input: { readonly pageId: string }) => getAiLevelForPage(access, input),
    consumeAiQuota: (input: { readonly pageId: string; readonly units: number }) => consumeAiQuota(access, input),
    recordAiUse: (input: Parameters<typeof recordAiUse>[1]) => recordAiUse(access, input),
    recordAiModerationFlag: (input: Parameters<typeof recordAiModerationFlag>[1]) => recordAiModerationFlag(access, input),
  };
}

/** The AI client for `actor` (from the verified session) on this request. */
export async function aiClientFor(actor: Actor): Promise<AiClient> {
  const { db, aiSettings, flagSettings } = await getBindings();
  return createServerAiClient({
    env: aiSettings,
    // Null without a FLAGS binding: then every flag, and every AI helper, is off.
    flags: await createFlagEvaluatorFromEnv(flagSettings, flagshipProviderFromEnv(flagSettings)),
    data: aiDataAccessFor({ db, actor }),
  });
}

/**
 * Whether an AI helper is switched on for a family here (SS-78): its vendor
 * signed and allowlisted, and the `ai-helpers` kill switch and its own flag
 * on. For showing or hiding a button only: the AI client checks all of it
 * again on every call. Today every helper is off, so this is false. Any
 * failure: false.
 */
export async function aiHelperOpenFor(feature: AiFeature, provider: string, familyId: string): Promise<boolean> {
  try {
    const { aiSettings, flagSettings } = await getBindings();
    return await aiHelperOpen({
      env: aiSettings,
      flags: await createFlagEvaluatorFromEnv(flagSettings, flagshipProviderFromEnv(flagSettings)),
      feature,
      provider,
      familyId,
    });
  } catch {
    return false;
  }
}

/**
 * Whether this Worker is in AI demo mode (SS-199, owner decision
 * 2026-12-20): dev or staging, with an unsigned vendor on AI_DEMO_PROVIDERS.
 * Screens that call an AI feature then show "Demo: synthetic data only".
 * Always false in production and locally. Any failure: false (no notice is
 * needed where no unsigned vendor can be reached).
 */
export async function aiDemoModeOn(): Promise<boolean> {
  try {
    const { aiSettings } = await getBindings();
    return aiDemoMode(aiSettings);
  } catch {
    return false;
  }
}
