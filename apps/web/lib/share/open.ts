import { createFlagEvaluatorFromEnv, flagshipProviderFromEnv } from "@storybook-studio/flags";
import { getBindings } from "@/lib/bindings";

/**
 * Whether family share links are switched on for a family (SS-103, the
 * `family-share-links` flag). Off by default, and off on any failure: then
 * the parent's page is "not found", no link is made and no link opens.
 */
export async function shareLinksOpenFor(familyId: string): Promise<boolean> {
  try {
    const { flagSettings } = await getBindings();
    const flags = await createFlagEvaluatorFromEnv(flagSettings, flagshipProviderFromEnv(flagSettings));
    return await flags.isEnabled("family-share-links", familyId);
  } catch {
    return false;
  }
}
