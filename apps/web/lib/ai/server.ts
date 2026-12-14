import { createServerAiClient, type AiClient } from "@storybook-studio/ai";
import { consumeAiQuota, getAiLevelForPage, recordAiModerationFlag, recordAiUse, type AccessContext } from "@storybook-studio/db/access";
import { createFlagEvaluatorFromEnv, type FlagProvider } from "@storybook-studio/flags";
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
//     the admin review queue (`recordAiModerationFlag`); image and audio
//     output stays withheld until its own moderation lands (SS-107);
//   - the per-book AI-use log (`recordAiUse`), written before any output is
//     released.
//
// The actor must come from the verified session (`currentParent()` or the
// kid-mode child), never from the request. The caller builds the
// AiCallContext from that same actor and the loaded page; the access check
// refuses a context that names another family, book or child.
//
// No flag provider exists until SS-169 (every flag off) and no provider has
// signed terms (SS-116), so today every call is refused. That is the
// intended state. No moderation classifier is passed: none is signed, so the
// local checks stand alone.

/** The flag provider. None until the LaunchDarkly adapter lands (SS-169): every flag is off. */
const flagProvider: FlagProvider | null = null;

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
  const { db, aiSettings } = await getBindings();
  return createServerAiClient({
    env: aiSettings,
    flags: await createFlagEvaluatorFromEnv(aiSettings, flagProvider),
    data: aiDataAccessFor({ db, actor }),
  });
}
