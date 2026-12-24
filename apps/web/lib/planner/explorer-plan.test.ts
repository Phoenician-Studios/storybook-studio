import { storyPageCounts } from "@storybook-studio/book-layout";
import { explorerStoryTypes as storedStoryTypes } from "@storybook-studio/db/access";
import { describe, expect, it } from "vitest";
import { planToOutline } from "./outline";
import { boardPagePrompts } from "./page-prompts";
import {
  addCard,
  canAddCard,
  columnPrompts,
  editCard,
  emptyExplorerPlan,
  isBoardReady,
  MAX_BOARD_CARDS,
  moveCard,
  removeCard,
  setCharacter,
  toggleStoryType,
  boardColumns,
  storyTypeInfo,
  storyTypes,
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
    expect(columnPrompts(emptyExplorerPlan, "middle")).toEqual(["What happens in the middle?"]);
    const mystery = toggleStoryType(emptyExplorerPlan, "mystery");
    expect(columnPrompts(mystery, "middle")).toEqual(["What clues are found? Who seems suspicious?"]);
    let plan = setCharacter(mystery, "name", "Nell");
    for (const column of ["beginning", "middle", "end"] as const) plan = addCard(plan, column, column);
    expect(isBoardReady(plan)).toBe(false);
    for (const column of ["beginning", "middle", "end"] as const) plan = editCard(plan, column, "words");
    expect(isBoardReady(plan)).toBe(true);
    expect(isBoardReady(setCharacter(plan, "name", "   "))).toBe(false);
  });
});

describe("story types (SS-68, more in SS-133)", () => {
  it("offers the five from the product plan the four from SS-133 and the three from SS-226, the same ones the server saves", () => {
    expect(storyTypes.map((t) => storyTypeInfo[t].name)).toEqual([
      "Adventure",
      "Mystery",
      "Friendship",
      "How-to",
      "Poems",
      "Fairy tale",
      "Funny story",
      "Animal tale",
      "Big feelings",
      "Valuable lesson",
      "Superhero",
      "Supervillain",
    ]);
    expect([...storyTypes]).toEqual([...storedStoryTypes]);
  });

  it("picking a story type writes nothing: only the story type changes", () => {
    for (const t of storyTypes) {
      expect(toggleStoryType(emptyExplorerPlan, t)).toEqual({ ...emptyExplorerPlan, answers: { ...emptyExplorerPlan.answers, storyTypes: [t] } });
    }
  });

  it("keeps several story types, in the order picked, and drops one when it's picked again (SS-226)", () => {
    const both = toggleStoryType(toggleStoryType(emptyExplorerPlan, "supervillain"), "funny");
    expect(both.answers.storyTypes).toEqual(["supervillain", "funny"]);
    expect(columnPrompts(both, "end")).toEqual([storyTypeInfo.supervillain.prompts.end, storyTypeInfo.funny.prompts.end]);
    expect(toggleStoryType(both, "supervillain").answers.storyTypes).toEqual(["funny"]);
  });

  it("with several story types, the outline's prompt pages take turns", () => {
    let plan = toggleStoryType(toggleStoryType(emptyExplorerPlan, "superhero"), "supervillain");
    plan = editCard(addCard(plan, "end", "e1"), "e1", "The city cheers");
    const notes = planToOutline(plan, 12).map((p) => p.note);
    const [hero, villain] = [storyTypeInfo.superhero.prompts, storyTypeInfo.supervillain.prompts];
    // Then the page prompts, rather than the first one again (SS-233).
    expect(notes.slice(0, 3)).toEqual([hero.beginning, villain.beginning, boardPagePrompts(plan.answers, "beginning")[0]]);
    // A card takes its own page; the prompts still start from the first one.
    expect(notes.slice(9)).toEqual(["The city cheers", hero.end, villain.end]);
  });

  it("prompts ask about the story, never about the child (name, school, home, family)", () => {
    for (const t of storyTypes) {
      for (const column of boardColumns) {
        const prompt = storyTypeInfo[t].prompts[column];
        expect(prompt.trim(), t).not.toBe("");
        expect(prompt, t).not.toMatch(/your (name|school|address|street|town|city|family|mum|dad|phone)|where you live|how old are you/i);
      }
    }
  });

  it("no one-click book: a story type alone makes an outline of its prompts only", () => {
    for (const t of storyTypes) {
      for (const count of storyPageCounts) {
        const outline = planToOutline(toggleStoryType(emptyExplorerPlan, t), count);
        expect(outline).toHaveLength(count);
        const ours = boardColumns.flatMap((c) => [storyTypeInfo[t].prompts[c], ...boardPagePrompts(emptyExplorerPlan.answers, c)]);
        for (const page of outline) expect(ours).toContain(page.note);
      }
    }
  });
});
