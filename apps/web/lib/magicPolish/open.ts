import { aiLevelAllows, defaultMagicPolishAdapter, pagePictureProvider } from "@storybook-studio/ai";
import { AccessDeniedError, InvalidInputError, getAiLevelForPage, type AccessContext, type AiLevel, type ImageRequestFeature } from "@storybook-studio/db/access";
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

/** The provider each AI picture helper calls. */
const pictureHelperProviders: Readonly<Record<ImageRequestFeature, string>> = { magic_polish: magicPolishProvider, page_picture: pagePictureProvider };

/**
 * Which of these AI picture helpers are open on the page, from one read of
 * its AI level: Magic Polish and page pictures (SS-237) share every check but
 * their own flag and provider.
 */
export async function openPictureHelpers(ctx: AccessContext, pageId: string, features: readonly ImageRequestFeature[]): Promise<ReadonlySet<ImageRequestFeature>> {
  let aiLevel: AiLevel;
  let familyId: string;
  try {
    ({ aiLevel, scope: { familyId } } = await getAiLevelForPage(ctx, { pageId }));
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) return new Set();
    throw error;
  }
  const allowed = features.filter((feature) => aiLevelAllows(aiLevel, feature));
  const on = await Promise.all(allowed.map((feature) => aiHelperOpenFor(feature, pictureHelperProviders[feature], familyId)));
  return new Set(allowed.filter((_, i) => on[i]));
}

export async function magicPolishOpen(ctx: AccessContext, pageId: string): Promise<boolean> {
  return (await openPictureHelpers(ctx, pageId, ["magic_polish"])).has("magic_polish");
}

export async function pagePicturesOpen(ctx: AccessContext, pageId: string): Promise<boolean> {
  return (await openPictureHelpers(ctx, pageId, ["page_picture"])).has("page_picture");
}
