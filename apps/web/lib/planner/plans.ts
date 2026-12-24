import type { StoryPlanView } from "@storybook-studio/db/access";
import type { ExplorerPlan } from "./explorer-plan";
import type { ParentPlan } from "./parent-plan";
import type { StoryPlan } from "./story-plan";

/** Any plan the planner saves: the Junior spine (SS-67), the Explorer board (SS-68) or the parent board (SS-69). */
export type PlannerPlan = StoryPlan | ExplorerPlan | ParentPlan;

/**
 * A saved plan, as the planner and the outline use it. A parent board
 * (SS-69) on a book that has left parent mode opens as an Explorer board with
 * the same answers and no template: it is saved as one from then on.
 */
export function plannerPlanFrom(saved: StoryPlanView, parentMode: boolean): PlannerPlan {
  switch (saved.structure) {
    case "explorer_board":
      return { structure: "explorer_board", answers: saved.answers };
    case "parent_board": {
      if (parentMode) return { structure: "parent_board", answers: saved.answers };
      const { character, setting, storyTypes, board } = saved.answers;
      return { structure: "explorer_board", answers: { character, setting, storyTypes, board } };
    }
    case "junior_spine":
      return { structure: "junior_spine", answers: saved.answers };
  }
}
