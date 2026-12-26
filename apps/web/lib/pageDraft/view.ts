import { aiLevelAllows, aiOutputLabel, pageDraftProvider } from "@storybook-studio/ai";
import { AccessDeniedError, InvalidInputError, getAiLevelForPage, getBook, getPageDraftSource, type AccessContext } from "@storybook-studio/db/access";
import type { AiLabelView } from "@/components/ai/types";
import { aiHelperOpenFor } from "@/lib/ai/server";

/**
 * Whether the editor offers an AI draft of this page's words (SS-235), and
 * its label: for whoever may write the page (SS-240; in a parent-written book
 * only the family's parent), on a book whose pages came from a story plan, at
 * AI level Full while the helper is switched on for the family. This only
 * hides the panel: the server action and the AI client check everything again
 * on every ask.
 */
export async function loadPageDraftView(ctx: AccessContext, bookId: string, pageId: string, canWrite: boolean): Promise<{ label: AiLabelView } | undefined> {
  if (!canWrite) return undefined;
  try {
    // First, so a family without the helper isn't asked for (and audited) anything more.
    const { familyId } = await getBook(ctx, bookId);
    if (!(await aiHelperOpenFor("page_draft", pageDraftProvider, familyId))) return undefined;
    await getPageDraftSource(ctx, { pageId });
    const { aiLevel } = await getAiLevelForPage(ctx, { pageId });
    if (!aiLevelAllows(aiLevel, "page_draft")) return undefined;
  } catch (error) {
    // May not have this page drafted, no plan behind the book, or no AI consent: no panel.
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) return undefined;
    throw error;
  }
  const label = aiOutputLabel("page_draft");
  return { label: { text: label.text, kidText: label.kidText } };
}
