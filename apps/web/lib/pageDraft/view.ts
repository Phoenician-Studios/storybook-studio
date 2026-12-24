import { aiLevelAllows, aiOutputLabel, pageDraftProvider } from "@storybook-studio/ai";
import { AccessDeniedError, InvalidInputError, getAiLevelForPage, getPageDraftSource, type AccessContext } from "@storybook-studio/db/access";
import type { AiLabelView } from "@/components/ai/types";
import { aiHelperOpenFor } from "@/lib/ai/server";

/**
 * Whether the editor offers an AI draft of this page's words (SS-235), and
 * its label. Only for the family's parent in a parent session (never a
 * kid-mode child, never a co-author) who may write the page, on a parent-mode
 * book whose pages came from a story plan, at AI level Full while the helper
 * is switched on for the family. This only hides the panel: the server action
 * and the AI client check everything again on every ask.
 */
export async function loadPageDraftView(ctx: AccessContext, pageId: string, canWrite: boolean): Promise<{ label: AiLabelView } | undefined> {
  if (!canWrite || ctx.actor.kind !== "parent") return undefined;
  try {
    const source = await getPageDraftSource(ctx, { pageId });
    if (!(await aiHelperOpenFor("page_draft", pageDraftProvider, source.scope.familyId))) return undefined;
    const { aiLevel, scope } = await getAiLevelForPage(ctx, { pageId });
    if (scope.childProfileId !== null || !aiLevelAllows(aiLevel, "page_draft")) return undefined;
  } catch (error) {
    // Not the family's parent, not a parent-mode book with a plan, or no AI consent: no panel.
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) return undefined;
    throw error;
  }
  const label = aiOutputLabel("page_draft");
  return { label: { text: label.text, kidText: label.kidText } };
}
