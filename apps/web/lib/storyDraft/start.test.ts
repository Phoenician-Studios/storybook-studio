import { hasDraftStart, minPageIdeasCards } from "@storybook-studio/ai";
import { describe, expect, it } from "vitest";
import { pageIdeasPlanFrom } from "@/lib/pageIdeas/plan";
import { emptyExplorerPlan, type BoardColumn } from "@/lib/planner/explorer-plan";
import { emptyJuniorPlan } from "@/lib/planner/story-plan";
import { canStartDraft, minDraftCards } from "./start";

// The planner's hint must match what the server decides (SS-244). Synthetic data only.
const board = (cards: readonly string[]) => {
  const columns: readonly BoardColumn[] = ["beginning", "middle", "end"];
  const answers = { ...emptyExplorerPlan.answers.board };
  cards.forEach((text, i) => {
    const column = columns[i % 3] ?? "middle";
    answers[column] = [...answers[column], { id: `c${i}`, text }];
  });
  return { ...emptyExplorerPlan, answers: { ...emptyExplorerPlan.answers, board: answers } };
};

describe("canStartDraft", () => {
  it("agrees with the server's rule", () => {
    expect(minDraftCards).toBe(minPageIdeasCards);
    const idea = [null, "Olo finds a feather."];
    for (const plan of [emptyJuniorPlan, emptyExplorerPlan, board(["Olo wakes", "Olo flies"]), board(["Olo wakes", " ", "Olo sleeps"]), board(["Olo wakes", "Olo flies", "Olo sleeps"])]) {
      for (const ideas of [null, [null, " "], idea]) expect(canStartDraft(plan, 12, ideas)).toBe(hasDraftStart(pageIdeasPlanFrom(plan, 12), ideas));
    }
    expect(canStartDraft(board(["Olo wakes", "Olo flies"]), 12, null)).toBe(false);
    expect(canStartDraft(board(["Olo wakes", "Olo flies"]), 12, idea)).toBe(true);
  });
});
