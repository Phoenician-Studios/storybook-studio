import { aiLevelAllows, defaultMagicPolishAdapter } from "@storybook-studio/ai";
import { AccessDeniedError, InvalidInputError, getAiLevelForPage, type AccessContext } from "@storybook-studio/db/access";
import { aiHelperOpenFor } from "@/lib/ai/server";

// Server-only (SS-84): whether Magic Polish is open on a page for the
// session's actor. AI level Full on the page (read from D1 through the policy
// layer: VPC, the family's ai_features consent, may change the page), and the
// helper switched on for the book's family (`aiHelperOpenFor`: its provider
// allowed, the `ai-helpers` kill switch and the `magic_polish` flag). The
// editor uses it to show the entry, and `requestMagicPolishAction` checks it
// again before anything is asked; the data-access layer and the job check
// the level again on their own. Any refusal or failure: closed.

/** The provider the pipeline calls today (OpenAI gpt-image in demo mode, SS-199; SS-59 picks the launch vendor). */
export const magicPolishProvider = defaultMagicPolishAdapter.provider;

export async function magicPolishOpen(ctx: AccessContext, pageId: string): Promise<boolean> {
  let aiLevel;
  let familyId;
  try {
    ({ aiLevel, scope: { familyId } } = await getAiLevelForPage(ctx, { pageId }));
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) return false;
    throw error;
  }
  if (!aiLevelAllows(aiLevel, "magic_polish")) return false;
  return aiHelperOpenFor("magic_polish", magicPolishProvider, familyId);
}
