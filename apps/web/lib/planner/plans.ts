import type { ExplorerPlan } from "./explorer-plan";
import type { StoryPlan } from "./story-plan";

/** Any plan the planner saves: the Junior spine (SS-67) or the Explorer board (SS-68). */
export type PlannerPlan = StoryPlan | ExplorerPlan;
