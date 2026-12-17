import type { StoryPlanView } from "@storybook-studio/db/access";
import type { ExplorerPlan } from "./explorer-plan";
import type { ParentPlan } from "./parent-plan";
import type { StoryPlan } from "./story-plan";

/** Any plan the planner saves: the Junior spine (SS-67), the Explorer board (SS-68) or the parent board (SS-69). */
export type PlannerPlan = StoryPlan | ExplorerPlan | ParentPlan;

/** A saved plan, as the planner and the outline use it. */
export function plannerPlanFrom(saved: StoryPlanView): PlannerPlan {
  switch (saved.structure) {
    case "explorer_board":
      return { structure: "explorer_board", answers: saved.answers };
    case "parent_board":
      return { structure: "parent_board", answers: saved.answers };
    case "junior_spine":
      return { structure: "junior_spine", answers: saved.answers };
  }
}
