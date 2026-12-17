import { aiLevelAllows, aiOutputLabel } from "@storybook-studio/ai";
import { AccessDeniedError, getAiLevelForPage, type AccessContext } from "@storybook-studio/db/access";
import type { AiLabelView } from "@/components/ai/types";

/**
 * Whether the editor shows Story Coach (SS-77) on a page, and its label.
 * Only for someone who may write the page, at an AI level that allows the
 * coach (Light or Full, read from D1 through the policy layer, which also
 * needs the family's ai_features consent). This only hides the panel: the
 * server action and the AI client check the level again on every tap.
 */
export async function loadStoryCoachView(ctx: AccessContext, pageId: string, canWrite: boolean): Promise<{ label: AiLabelView } | undefined> {
  if (!canWrite) return undefined;
  try {
    const { aiLevel } = await getAiLevelForPage(ctx, { pageId });
    if (aiLevel !== "light" && aiLevel !== "full") return undefined;
    if (!aiLevelAllows(aiLevel, "story_coach")) return undefined;
  } catch (error) {
    // No consent for AI helpers, or no AI on this page for this person: no panel.
    if (error instanceof AccessDeniedError) return undefined;
    throw error;
  }
  const label = aiOutputLabel("story_coach");
  return { label: { text: label.text, kidText: label.kidText } };
}
