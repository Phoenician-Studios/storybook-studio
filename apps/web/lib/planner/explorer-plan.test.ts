import { describe, expect, it } from "vitest";
import {
  addCard,
  canAddCard,
  columnPrompt,
  editCard,
  emptyExplorerPlan,
  isBoardReady,
  MAX_BOARD_CARDS,
  moveCard,
  removeCard,
  setCharacter,
  setStoryType,
  type ExplorerPlan,
} from "./explorer-plan";

const cardsOf = (plan: ExplorerPlan) => ({
  beginning: plan.answers.board.beginning.map((c) => c.id),
  middle: plan.answers.board.middle.map((c) => c.id),
  end: plan.answers.board.end.map((c) => c.id),
});

describe("Explorer board model", () => {
  it("keeps typed words exactly as entered", () => {
    let plan = setCharacter(emptyExplorerPlan, "name", "  Nell Hraper $& ");
    plan = editCard(addCard(plan, "beginning", "c1"), "c1", " teh light goes dark ");
    expect(plan.answers.character.name).toBe("  Nell Hraper $& ");
    expect(plan.answers.board.beginning[0]?.text).toBe(" teh light goes dark ");
  });

  it("moves cards within and between columns, and removes them", () => {
    let plan = emptyExplorerPlan;
    for (const id of ["a", "b", "c"]) plan = addCard(plan, "beginning", id);
    plan = moveCard(plan, "c", { column: "beginning", index: 0 });
    expect(cardsOf(plan).beginning).toEqual(["c", "a", "b"]);
    plan = moveCard(plan, "a", { column: "middle", index: 5 });
    expect(cardsOf(plan)).toEqual({ beginning: ["c", "b"], middle: ["a"], end: [] });
    plan = removeCard(plan, "b");
    expect(cardsOf(plan).beginning).toEqual(["c"]);
    expect(moveCard(plan, "missing", { column: "end", index: 0 })).toBe(plan);
  });

  it("caps a column at 12 cards, by adding or by moving", () => {
    let plan = emptyExplorerPlan;
    for (let i = 0; i < MAX_BOARD_CARDS; i++) plan = addCard(plan, "middle", `m${i}`);
    expect(canAddCard(plan, "middle")).toBe(false);
    expect(addCard(plan, "middle", "extra")).toBe(plan);
    plan = addCard(plan, "end", "e1");
    expect(moveCard(plan, "e1", { column: "middle", index: 0 })).toBe(plan);
  });

  it("uses the story type's prompts, and is ready with a name and words in each part", () => {
    expect(columnPrompt(emptyExplorerPlan, "middle")).toBe("What happens in the middle?");
    const mystery = setStoryType(emptyExplorerPlan, "mystery");
    expect(columnPrompt(mystery, "middle")).toBe("What clues are found? Who seems suspicious?");
    let plan = setCharacter(mystery, "name", "Nell");
    for (const column of ["beginning", "middle", "end"] as const) plan = addCard(plan, column, column);
    expect(isBoardReady(plan)).toBe(false);
    for (const column of ["beginning", "middle", "end"] as const) plan = editCard(plan, column, "words");
    expect(isBoardReady(plan)).toBe(true);
    expect(isBoardReady(setCharacter(plan, "name", "   "))).toBe(false);
  });
});
