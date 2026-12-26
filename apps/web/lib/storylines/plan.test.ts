import { hasStoryBasics, maxStorylinePointLength, storylineShape } from "@storybook-studio/ai";
import { describe, expect, it } from "vitest";
import { addCard, addStoryline, boardColumns, editCard, emptyExplorerPlan, MAX_CARD_TEXT, setCharacter, setSetting, storylineFits, toggleStoryType, type BoardCard } from "@/lib/planner/explorer-plan";
import { planToOutline } from "@/lib/planner/outline";
import { emptyParentPlan, hasBasics, isPlanReady, setTemplate } from "@/lib/planner/parent-plan";
import { storylinesPlanFrom } from "./plan";

// The board as AI storylines read it, and what picking one puts on it
// (SS-239). Synthetic answers only.

const basics = toggleStoryType(setSetting(setCharacter(emptyExplorerPlan, "name", "Wobble-Bot"), "place", "a moon fair"), "funny");
const mine = editCard(addCard(basics, "beginning", "c1"), "c1", "he eats wobblefast");
const ids = () => {
  let n = 0;
  return () => `new-${++n}`;
};
const texts = (cards: readonly BoardCard[]) => cards.map((card) => card.text);
const parts = { beginning: ["a bell rings"], middle: ["it stops", "he looks", "he finds it"], end: ["all cheer"] };

describe("storylinesPlanFrom", () => {
  it("carries the author's words and cards, and leaves out cards an earlier storyline gave", () => {
    const board = addStoryline(mine, { end: ["all cheer"] }, new Map(), ids());
    expect(storylinesPlanFrom(board)).toEqual({ character: "Wobble-Bot", traits: "", wants: "", place: "a moon fair", when: "", kinds: ["Funny story"], cards: [{ part: "beginning", text: "he eats wobblefast" }] });
  });

  it("the button and the server agree on when there is enough to ask; a parent template is a kind of story", () => {
    const parent = setSetting(setCharacter(emptyParentPlan, "name", "Sam"), "place", "home");
    for (const [plan, enough] of [[emptyExplorerPlan, false], [basics, true], [setCharacter(basics, "name", " "), false], [parent, false], [setTemplate(parent, "bedtime"), true]] as const) {
      expect(hasBasics(plan)).toBe(enough);
      expect(hasStoryBasics(storylinesPlanFrom(plan))).toBe(enough);
    }
    expect(isPlanReady(basics)).toBe(true);
  });
});

describe("addStoryline", () => {
  it("adds marked cards after the author's own, and changes nothing else", () => {
    const next = addStoryline(mine, parts, new Map(), ids());
    expect(next.answers.board.beginning).toEqual([{ id: "c1", text: "he eats wobblefast" }, { id: "new-1", text: "a bell rings", ai: true }]);
    expect(texts(next.answers.board.middle)).toEqual(parts.middle);
    expect({ ...next.answers, board: null }).toEqual({ ...mine.answers, board: null });
  });

  it("a new pick replaces the earlier one in its parts, except cards the author changed", () => {
    const first = addStoryline(mine, parts, new Map(), ids());
    const added = new Map(boardColumns.flatMap((column) => first.answers.board[column].filter((card) => card.ai).map((card) => [card.id, card.text] as const)));
    const edited = editCard(first, first.answers.board.middle[0]!.id, "it stops at noon");
    let n = 0;
    const next = addStoryline(edited, { middle: ["a cat comes"] }, added, () => `again-${++n}`);
    expect(texts(next.answers.board.middle)).toEqual(["it stops at noon", "a cat comes"]);
    expect(texts(next.answers.board.end)).toEqual(["all cheer"]);
  });

  it("says when a pick doesn't fit, rather than dropping any of it", () => {
    let full = basics;
    for (let i = 0; i < 40; i++) full = editCard(addCard(full, "middle", `c${i}`), `c${i}`, "words");
    expect(storylineFits(full, parts, new Map())).toBe(false);
    expect(storylineFits(mine, parts, new Map())).toBe(true);
  });

  it("every plot point fits a card, and a whole storyline fits the shortest book", () => {
    expect(maxStorylinePointLength).toBeLessThanOrEqual(MAX_CARD_TEXT);
    const next = addStoryline(basics, parts, new Map(), ids());
    expect(parts.middle).toHaveLength(storylineShape.middle);
    const outline = planToOutline(next, 12);
    for (const point of Object.values(parts).flat()) expect(outline.some((page) => page.ai && page.note.includes(point)), point).toBe(true);
    expect(planToOutline(mine, 12).some((page) => page.ai)).toBe(false);
  });
});
