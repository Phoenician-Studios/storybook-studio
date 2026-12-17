import { aiLevelAllows, aiOutputLabel } from "@storybook-studio/ai";
import { AccessDeniedError, InvalidInputError, getAiLevelForPage, getParentWritingHelpSource, type AccessContext } from "@storybook-studio/db/access";
import type { AiLabelView } from "@/components/ai/types";

/**
 * Whether the editor shows parent-mode writing help (SS-80) on a page, and
 * its label. Only for the family's parent in a parent session (never a
 * kid-mode child, never a co-author), on a book in parent mode, who may write
 * the page, at an AI level that allows it (read from D1 through the policy
 * layer, with the family's ai_features consent). This only hides the panel:
 * the server action and the AI client check everything again on every ask.
 */
export async function loadParentWritingHelpView(ctx: AccessContext, pageId: string, canWrite: boolean): Promise<{ label: AiLabelView } | undefined> {
  if (!canWrite || ctx.actor.kind !== "parent") return undefined;
  try {
    await getParentWritingHelpSource(ctx, { pageId });
    const { aiLevel, scope } = await getAiLevelForPage(ctx, { pageId });
    if (scope.childProfileId !== null || !aiLevelAllows(aiLevel, "parent_writing_help")) return undefined;
  } catch (error) {
    // Not the family's parent, not a parent-mode book, or no AI consent: no panel.
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) return undefined;
    throw error;
  }
  const label = aiOutputLabel("parent_writing_help");
  return { label: { text: label.text, kidText: label.kidText } };
}
