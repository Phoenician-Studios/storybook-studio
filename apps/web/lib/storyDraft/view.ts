import { aiLevelAllows, aiOutputLabel, storyDraftProvider } from "@storybook-studio/ai";
import { AccessDeniedError, InvalidInputError, getAiLevelForPage, getStoryDraftSource, type AccessContext } from "@storybook-studio/db/access";
import type { AiLabelView } from "@/components/ai/types";
import { aiDemoModeOn, aiHelperOpenFor } from "@/lib/ai/server";
import type { StoryDraftView } from "./types";

/** The label on words AI drafted (packages/ai). */
export function storyDraftLabel(): AiLabelView {
  const label = aiOutputLabel("story_draft");
  return { text: label.text, kidText: label.kidText };
}

/**
 * Whether the planner offers an AI draft of the book's empty pages (SS-238).
 * For whoever may write its pages (SS-240; in a parent-written book only the
 * family's parent), when they came from a story plan, at AI level Full, while
 * the helper is switched on and a page has no words yet.
 * This only hides the choice: the server action and the AI client check
 * everything again on every ask.
 */
export async function loadStoryDraftView(ctx: AccessContext, familyId: string, bookId: string): Promise<StoryDraftView | undefined> {
  // First, so a family without the helper isn't asked for (and audited) anything more.
  if (!(await aiHelperOpenFor("story_draft", storyDraftProvider, familyId))) return undefined;
  try {
    const source = await getStoryDraftSource(ctx, { bookId });
    if (source.pages.every((page) => page.text.trim() !== "")) return undefined;
    const { aiLevel } = await getAiLevelForPage(ctx, { pageId: source.pageId });
    if (!aiLevelAllows(aiLevel, "story_draft")) return undefined;
  } catch (error) {
    // May not have this book drafted, no pages from a plan, or no AI consent: not offered.
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) return undefined;
    throw error;
  }
  return { label: storyDraftLabel(), demo: await aiDemoModeOn() };
}
