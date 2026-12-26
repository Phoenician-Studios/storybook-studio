import type { StorylinesPlan } from "@storybook-studio/ai";
import { boardColumns, storyTypeInfo } from "@/lib/planner/explorer-plan";
import { type AnyBoardPlan, parentTemplateInfo, templateOf } from "@/lib/planner/parent-plan";

/**
 * A saved board as the AI storylines read it (SS-239): the author's answers
 * and the plot cards they wrote. Cards from an earlier storyline are left out,
 * so asking again gives new plots.
 */
export function storylinesPlanFrom(plan: AnyBoardPlan): StorylinesPlan {
  const { character, setting, storyTypes, board } = plan.answers;
  const template = templateOf(plan);
  return {
    character: character.name,
    traits: character.traits,
    wants: character.wants,
    place: setting.place,
    when: setting.when,
    kinds: [...(template === null ? [] : [parentTemplateInfo[template].name]), ...storyTypes.map((type) => storyTypeInfo[type].name)],
    cards: boardColumns.flatMap((part) => board[part].filter((card) => card.ai !== true && card.text.trim() !== "").map((card) => ({ part, text: card.text }))),
  };
}
