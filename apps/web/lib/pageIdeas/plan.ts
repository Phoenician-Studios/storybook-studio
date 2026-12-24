import type { PageIdeasPlan } from "@storybook-studio/ai";
import type { StoryPageCount } from "@storybook-studio/book-layout";
import { storyTypeInfo } from "@/lib/planner/explorer-plan";
import { answerLabel } from "@/lib/planner/junior-cards";
import { planToOutline } from "@/lib/planner/outline";
import { parentTemplateInfo, templateOf } from "@/lib/planner/parent-plan";
import type { PlannerPlan } from "@/lib/planner/plans";

/**
 * A saved plan as the AI page ideas read it (SS-234): the author's answers,
 * and the outline's pages with their own card, or none. Our outline prompts
 * are left out: they aren't the author's words.
 */
export function pageIdeasPlanFrom(plan: PlannerPlan, storyPages: StoryPageCount): PageIdeasPlan {
  const pages = planToOutline(plan, storyPages).map((page) => ({ part: page.label, card: page.card }));
  if (plan.structure === "junior_spine") {
    return {
      character: answerLabel("hero", plan.answers.hero) ?? "",
      traits: "",
      wants: "",
      place: answerLabel("place", plan.answers.place) ?? "",
      when: "",
      kinds: [],
      pages,
    };
  }
  const { character, setting, storyTypes } = plan.answers;
  const template = templateOf(plan);
  return {
    character: character.name,
    traits: character.traits,
    wants: character.wants,
    place: setting.place,
    when: setting.when,
    kinds: [...(template === null ? [] : [parentTemplateInfo[template].name]), ...storyTypes.map((type) => storyTypeInfo[type].name)],
    pages,
  };
}
