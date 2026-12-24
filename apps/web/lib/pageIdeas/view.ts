import { aiLevelAllows, aiOutputLabel, pageIdeasProvider } from "@storybook-studio/ai";
import { AccessDeniedError, InvalidInputError, getAiLevelForPage, getPageIdeasSource, type AccessContext, type StoryPlanView } from "@storybook-studio/db/access";
import type { AiLabelView } from "@/components/ai/types";
import { aiDemoModeOn, aiHelperOpenFor } from "@/lib/ai/server";
import type { PageIdeasView } from "./types";

/** The label on every AI page idea. */
export function pageIdeasLabel(): AiLabelView {
  const label = aiOutputLabel("page_ideas");
  return { text: label.text, kidText: label.kidText };
}

/**
 * What the planner shows of AI page ideas (SS-234): the ideas in use, and,
 * for someone who may ask (AI level Full, consent, the helper switched on),
 * the button and any ideas waiting for an answer. Undefined when there is
 * nothing to show. This only hides controls: the server actions and the AI
 * client check everything again. Ideas already in use stay when AI is turned
 * off, like a chosen AI picture; the author can drop them at any time.
 */
export async function loadPageIdeasView(ctx: AccessContext, familyId: string, saved: StoryPlanView | null): Promise<PageIdeasView | undefined> {
  // Ideas are for pages that exist (SS-70).
  if (saved === null || saved.pageCount === null) return undefined;
  const chosen = saved.pageIdeas?.chosen ?? null;
  const canAsk = await mayAsk(ctx, familyId, saved.bookId);
  if (!canAsk && chosen === null) return undefined;
  return { label: pageIdeasLabel(), canAsk, demo: canAsk && (await aiDemoModeOn()), offered: canAsk ? (saved.pageIdeas?.offered ?? null) : null, chosen };
}

async function mayAsk(ctx: AccessContext, familyId: string, bookId: string): Promise<boolean> {
  // First, so a family without the helper isn't asked for (and audited) an AI-level read.
  if (!(await aiHelperOpenFor("page_ideas", pageIdeasProvider, familyId))) return false;
  try {
    const { pageId } = await getPageIdeasSource(ctx, { bookId });
    const { aiLevel } = await getAiLevelForPage(ctx, { pageId });
    return aiLevelAllows(aiLevel, "page_ideas");
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) return false;
    throw error;
  }
}
