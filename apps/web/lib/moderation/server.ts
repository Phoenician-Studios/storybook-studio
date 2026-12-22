import { imageModerationDemoMode, serverImageModerator, type ImageModerator } from "@storybook-studio/ai";
import { moderateAsset, moderateBookPictures, type AccessContext, type AssetModerationStatus, type ReleasePictureOptions } from "@storybook-studio/db/access";
import { createFlagEvaluatorFromEnv, flagshipProviderFromEnv } from "@storybook-studio/flags";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";

// Image moderation for one request (SS-107). Built like the AI client
// (lib/ai/server.ts): the gateway settings and the Flagship flags. The vendor
// (Azure AI Content Safety, behind AI Gateway) needs signed terms in
// packages/ai `vendorTerms` and the environment's AI_ENABLED_PROVIDERS, and
// the `image-moderation` flag on for the family. None of that is in place
// yet, so `imageModeratorFor` returns null and nothing is read or sent.

/** The image moderator for this Worker, or null when no moderation vendor is configured here. */
export async function imageModeratorFor(): Promise<ImageModerator | null> {
  const { aiSettings, flagSettings } = await getBindings();
  return serverImageModerator({
    env: aiSettings,
    flags: await createFlagEvaluatorFromEnv(flagSettings, flagshipProviderFromEnv(flagSettings)),
  });
}

/**
 * Check a stored image after it was saved (`moderateAsset`, `asset.moderate`).
 * Never fails the save: a check that can't run leaves the image as it was
 * (an `unchecked` drawing stays shown, a `held` upload stays hidden), and
 * only the error name is logged. Returns the image's state, or null when no
 * check ran.
 */
export async function moderateStoredImage(access: AccessContext, assetId: string): Promise<AssetModerationStatus | null> {
  try {
    const moderator = await imageModeratorFor();
    if (moderator === null) return null;
    const { media } = await getBindings();
    return (await moderateAsset(access, media, moderator, assetId)).status;
  } catch (error) {
    serverLog.log("warn", "image_moderation.check_failed", { error: errorName(error) });
    return null;
  }
}

/**
 * The release gate's picture rule for a family's book (SS-107, option A, the
 * user's decision 2026-12-17). While image moderation is switched on for the
 * family (a signed vendor and the `image-moderation` flag), every picture the
 * book shows must have passed it: this first checks the ones not checked yet
 * (drawings saved before the switch-on included), then asks the gate to hold
 * the release for any that didn't pass. While it is off, canvas drawings go
 * through unchecked as they do today; held and blocked images never do.
 */
export async function releasePictureOptions(access: AccessContext, familyId: string, bookId: string): Promise<ReleasePictureOptions> {
  const moderator = await imageModeratorFor().catch(() => null);
  if (moderator === null) return {};
  if (!(await moderator.enabledFor({ familyId }))) return {};
  try {
    const { media } = await getBindings();
    await moderateBookPictures(access, media, moderator, bookId);
  } catch (error) {
    // The gate still requires every picture to have passed, so a failed check holds the release.
    serverLog.log("warn", "image_moderation.book_check_failed", { error: errorName(error) });
  }
  return { picturesMustPass: true };
}

/**
 * The picture rule for someone reading a shared copy (SS-103): while image
 * moderation is on for the family, every picture must have passed it. A
 * visitor never causes a check; the parent's visit to the share page does
 * (`releasePictureOptions`). A moderator that can't be built counts as on, so
 * a fault never shows an unchecked picture outside the family.
 */
export async function sharedPictureOptions(familyId: string): Promise<ReleasePictureOptions> {
  try {
    const moderator = await imageModeratorFor();
    return moderator !== null && (await moderator.enabledFor({ familyId })) ? { picturesMustPass: true } : {};
  } catch (error) {
    serverLog.log("warn", "image_moderation.rule_failed", { error: errorName(error) });
    return { picturesMustPass: true };
  }
}

/**
 * Whether image moderation here goes to its vendor through AI demo mode
 * (SS-199): dev or staging, with Azure AI Content Safety unsigned and on
 * AI_DEMO_PROVIDERS. Pictures are checked whatever the child's AI level, so
 * screens that save or check pictures show "Demo: synthetic data only" while
 * this is true. Always false in production and locally; any failure: false.
 */
export async function imageModerationDemoOn(): Promise<boolean> {
  try {
    const { aiSettings } = await getBindings();
    return imageModerationDemoMode(aiSettings);
  } catch {
    return false;
  }
}
