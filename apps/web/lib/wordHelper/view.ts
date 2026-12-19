import { aiLevelAllows, aiOutputLabel, readAloudProvider, wordHelperProvider } from "@storybook-studio/ai";
import { AccessDeniedError, getAiLevelForPage, type AccessContext } from "@storybook-studio/db/access";
import type { AiLabelView } from "@/components/ai/types";
import { aiHelperOpenFor } from "@/lib/ai/server";

/** What the editor shows of the word helper and read-back (SS-78) on a page. */
export interface WordToolsView {
  /** The word helper panel, with its "AI helper" label. */
  readonly wordHelper?: { readonly label: AiLabelView };
  /** "Hear my page", with its "Computer voice" label. */
  readonly readBack?: { readonly label: AiLabelView };
}

/**
 * Whether the editor shows the word helper and "Hear my page" (SS-78) on a
 * page. Each only for someone who may write the page, at an AI level that
 * allows it (Light or Full, read from D1 through the policy layer, which
 * also needs VPC and the family's ai_features consent), and only while the
 * helper is switched on for the book's family: its vendor signed and
 * allowlisted, the `ai-helpers` kill switch and its own flag on. Today
 * neither vendor is signed, so neither shows. This only hides the controls:
 * the server action, the endpoint and the AI client check again on every tap.
 */
export async function loadWordToolsView(ctx: AccessContext, pageId: string, canWrite: boolean): Promise<WordToolsView> {
  if (!canWrite) return {};
  let aiLevel;
  let familyId;
  try {
    ({ aiLevel, scope: { familyId } } = await getAiLevelForPage(ctx, { pageId }));
  } catch (error) {
    // No consent for AI helpers, or no AI on this page for this person: nothing shown.
    if (error instanceof AccessDeniedError) return {};
    throw error;
  }
  if (aiLevel !== "light" && aiLevel !== "full") return {};
  const label = (feature: "word_helper" | "read_aloud"): AiLabelView => {
    const { text, kidText } = aiOutputLabel(feature);
    return { text, kidText };
  };
  const [wordHelperOn, readBackOn] = await Promise.all([
    aiLevelAllows(aiLevel, "word_helper") ? aiHelperOpenFor("word_helper", wordHelperProvider, familyId) : false,
    aiLevelAllows(aiLevel, "read_aloud") ? aiHelperOpenFor("read_aloud", readAloudProvider, familyId) : false,
  ]);
  return {
    ...(wordHelperOn ? { wordHelper: { label: label("word_helper") } } : {}),
    ...(readBackOn ? { readBack: { label: label("read_aloud") } } : {}),
  };
}
