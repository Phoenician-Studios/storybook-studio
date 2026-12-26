import { aiLevelAllows, aiOutputLabel, storyDraftProvider } from "@storybook-studio/ai";
import { AccessDeniedError, InvalidInputError, getAiLevelForPage, getStoryDraftSource, type AccessContext } from "@storybook-studio/db/access";
import { aiDemoModeOn, aiHelperOpenFor } from "@/lib/ai/server";
import type { StoryDraftView } from "./types";

/**
 * Whether the planner offers an AI draft of the book's empty pages (SS-238).
 * Only for the family's parent in a parent session (never a kid-mode child or
 * a co-author), on a parent-mode book whose pages came from a story plan, at
 * AI level Full, while the helper is switched on and a page has no words yet.
 * This only hides the choice: the server action and the AI client check
 * everything again on every ask.
 */
export async function loadStoryDraftView(ctx: AccessContext, familyId: string, bookId: string): Promise<StoryDraftView | undefined> {
  if (ctx.actor.kind !== "parent") return undefined;
  // First, so a family without the helper isn't asked for (and audited) anything more.
  if (!(await aiHelperOpenFor("story_draft", storyDraftProvider, familyId))) return undefined;
  try {
    const source = await getStoryDraftSource(ctx, { bookId });
    if (source.pages.every((page) => page.text.trim() !== "")) return undefined;
    const { aiLevel, scope } = await getAiLevelForPage(ctx, { pageId: source.pageId });
    if (scope.childProfileId !== null || !aiLevelAllows(aiLevel, "story_draft")) return undefined;
  } catch (error) {
    // Not the family's parent, not a parent-mode book with a plan and pages, or no AI consent: not offered.
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) return undefined;
    throw error;
  }
  const label = aiOutputLabel("story_draft");
  return { label: { text: label.text, kidText: label.kidText }, demo: await aiDemoModeOn() };
}
