import type { StoryPageCount } from "@storybook-studio/book-layout";
import { planToOutline } from "@/lib/planner/outline";
import type { PlannerPlan } from "@/lib/planner/plans";

/** Pages with a card that a draft needs. The same as `minPageIdeasCards` in packages/ai (a test checks). */
export const minDraftCards = 3;

/** What `hasDraftStart` (packages/ai) will say, so the planner can tell the author before they ask. The server decides again. */
export function canStartDraft(plan: PlannerPlan, pages: StoryPageCount, ideas: readonly (string | null)[] | null | undefined): boolean {
  if (ideas?.some((idea) => idea !== null && idea.trim() !== "")) return true;
  return planToOutline(plan, pages).filter((page) => page.card !== null && page.card.trim() !== "").length >= minDraftCards;
}
