import { hasEnoughPlan } from "@storybook-studio/ai";
import { describe, expect, it } from "vitest";
import { addCard, editCard, emptyExplorerPlan, setCharacter, setSetting, toggleStoryType } from "@/lib/planner/explorer-plan";
import { pageNote, planToOutline } from "@/lib/planner/outline";
import { emptyParentPlan, setTemplate } from "@/lib/planner/parent-plan";
import { answer, emptyJuniorPlan } from "@/lib/planner/story-plan";
import { pageIdeasPlanFrom } from "./plan";

// The author's plan as AI page ideas read it (SS-234). Synthetic answers only.

const board = editCard(addCard(setSetting(setCharacter(emptyExplorerPlan, "name", "Wobble-Bot"), "place", "a moon fair"), "beginning", "c1"), "c1", "he eats wobblefast");

describe("pageIdeasPlanFrom", () => {
  it("carries the author's own words, and marks pages with only our prompt as having no card", () => {
    const plan = pageIdeasPlanFrom(toggleStoryType(board, "funny"), 16);
    expect(plan).toMatchObject({ character: "Wobble-Bot", place: "a moon fair", kinds: ["Funny story"] });
    expect(plan.pages).toHaveLength(16);
    expect(plan.pages[0]).toEqual({ part: "Beginning", card: "he eats wobblefast" });
    expect(plan.pages.slice(1).every((page) => page.card === null)).toBe(true);
  });

  it("names a parent template, and reads a Junior plan's answers", () => {
    expect(pageIdeasPlanFrom(setTemplate(emptyParentPlan, "bedtime"), 12).kinds).toEqual(["Bedtime story"]);
    const junior = answer(answer(emptyJuniorPlan, "hero", { kind: "typed", text: "Pip" }), "problem", { kind: "typed", text: "the moon fell" });
    const plan = pageIdeasPlanFrom(junior, 12);
    expect(plan.character).toBe("Pip");
    expect(plan.pages.filter((page) => page.card !== null).map((page) => page.card)).toEqual(["Pip", "the moon fell"]);
  });

  it("an empty plan is never enough for AI: our prompts don't count as the author's words", () => {
    for (const plan of [emptyJuniorPlan, emptyExplorerPlan, setTemplate(emptyParentPlan, "bedtime")]) expect(hasEnoughPlan(pageIdeasPlanFrom(plan, 24))).toBe(false);
  });
});

describe("pageNote", () => {
  const outline = planToOutline(board, 12);
  const ideas = outline.map((_, i) => (i === 2 ? null : `Idea ${i}?`));

  it("keeps the author's card next to the idea, and shows the idea in place of our prompt", () => {
    expect(pageNote(outline[0]!, ideas)).toEqual({ note: "Meet Wobble-Bot. he eats wobblefast", idea: "Idea 0?" });
    expect(pageNote(outline[1]!, ideas)).toEqual({ note: null, idea: "Idea 1?" });
  });

  it("a page without an idea, or a book without any, keeps its note", () => {
    expect(pageNote(outline[2]!, ideas)).toEqual({ note: outline[2]!.note, idea: null });
    expect(pageNote(outline[1]!, null)).toEqual({ note: outline[1]!.note, idea: null });
  });
});
