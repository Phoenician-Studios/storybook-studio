import { hasEnoughPlan, type PageIdeasPlan } from "../pageIdeas";

/**
 * Whether the author has decided enough for AI to draft pages (SS-244): cards
 * in the plan (their own, or from a storyline they picked), or page ideas they
 * chose to use. The plot board is optional (SS-239), but a draft still follows
 * a story the author picked, so a character, a place and a kind of story alone
 * are not enough: that would be a book from a prompt.
 */
export function hasDraftStart(plan: PageIdeasPlan, ideas: readonly (string | null)[] | null): boolean {
  return hasEnoughPlan(plan) || (ideas?.some((idea) => idea !== null && idea.trim() !== "") ?? false);
}
