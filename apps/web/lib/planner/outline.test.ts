import { storyPageCounts } from "@storybook-studio/book-layout";
import { describe, expect, it } from "vitest";
import { addCard, editCard, emptyExplorerPlan, setCharacter } from "./explorer-plan";
import { pagesPerBeat, pagesPerColumn, planToOutline } from "./outline";
import { answer, emptyJuniorPlan, juniorSteps } from "./story-plan";

const plan = [
  ["hero", { kind: "typed", text: "Pip teh dragon $&" }],
  ["place", { kind: "choice", choiceId: "city" }],
  ["problem", { kind: "typed", text: "the moon fell" }],
] as const;
const someAnswers = plan.reduce((p, [step, value]) => answer(p, step, value), emptyJuniorPlan);

describe("planToOutline", () => {
  it("makes exactly one note per story page, for every outline length, beats in story order", () => {
    for (const count of storyPageCounts) {
      const outline = planToOutline(someAnswers, count);
      expect(outline).toHaveLength(count);
      expect(outline.map((p) => p.position)).toEqual([...Array(count).keys()]);
      const order = outline.map((p) => juniorSteps.indexOf(p.beat as (typeof juniorSteps)[number]));
      expect(order).toEqual([...order].sort((a, b) => a - b));
      // Every beat gets at least one page, and its first page starts it.
      for (const step of juniorSteps) expect(outline.find((p) => p.beat === step)?.startsBeat).toBe(true);
    }
  });

  it("spreads the beats with the most room for the fix", () => {
    expect(pagesPerBeat(12)).toEqual({ hero: 2, place: 2, problem: 3, fix: 4, ending: 1 });
    expect(pagesPerBeat(16)).toEqual({ hero: 3, place: 3, problem: 4, fix: 5, ending: 1 });
    expect(pagesPerBeat(24)).toEqual({ hero: 4, place: 4, problem: 6, fix: 8, ending: 2 });
  });

  it("puts the child's own answers in the notes exactly as typed, and only notes: an outline page has no text", () => {
    const outline = planToOutline(someAnswers, 12);
    expect(outline[0]?.note).toBe("Meet your hero: Pip teh dragon $&. Who are they?");
    expect(outline[2]?.note).toBe("Show where it happens: A busy city.");
    expect(outline.find((p) => p.beat === "problem")?.note).toBe("Something goes wrong: the moon fell.");
    expect(outline.find((p) => p.beat === "fix")?.note).toBe("How does it get fixed?");
    for (const page of outline) expect(Object.keys(page).sort()).toEqual(["ai", "beat", "card", "label", "note", "position", "startsBeat"]);
  });

  it("works from an empty plan, with prompts only", () => {
    const outline = planToOutline(emptyJuniorPlan, 16);
    expect(outline[0]?.note).toBe("Meet your hero. Who are they?");
    expect(outline.at(-1)?.note).toBe("How does it end?");
  });

  it("never asks the same thing on two pages, on either board and at every length (SS-233)", () => {
    const named = setCharacter(setCharacter(emptyExplorerPlan, "name", "Nell"), "wants", "a lighthouse");
    for (const p of [emptyJuniorPlan, someAnswers, emptyExplorerPlan, named]) {
      for (const count of storyPageCounts) {
        const notes = planToOutline(p, count).map((page) => page.note);
        expect(new Set(notes).size).toBe(count);
        for (const note of notes) expect(note).not.toMatch(/your (name|school|address|street|town|city|family|mum|dad|phone)|where you live|how old are you/i);
      }
    }
  });
});

describe("planToOutline: a column with more cards than pages", () => {
  it("keeps every card, joining those that share a page", () => {
    let board = emptyExplorerPlan;
    for (const id of ["b1", "b2", "b3", "b4"]) board = editCard(addCard(board, "beginning", id), id, `Card ${id}`);
    const beginning = planToOutline(board, 12).filter((p) => p.beat === "beginning");
    expect(beginning.map((p) => p.note)).toEqual(["Card b1 · Card b2", "Card b3", "Card b4"]);
  });
});

describe("planToOutline: the Explorer board", () => {
  let board = setCharacter(emptyExplorerPlan, "name", "Nell");
  for (const [column, id, text] of [
    ["beginning", "b1", "The light goes dark"],
    ["middle", "m1", "A torn map"],
    ["middle", "m2", "  "],
    ["middle", "m3", "The ferry captain"],
  ] as const) board = editCard(addCard(board, column, id), id, text);

  it("gives the middle half the pages, for every outline length", () => {
    expect(pagesPerColumn(12)).toEqual({ beginning: 3, middle: 6, end: 3 });
    expect(pagesPerColumn(16)).toEqual({ beginning: 4, middle: 8, end: 4 });
    expect(pagesPerColumn(24)).toEqual({ beginning: 6, middle: 12, end: 6 });
    for (const count of storyPageCounts) expect(planToOutline(board, count)).toHaveLength(count);
  });

  it("spreads each column's cards over its pages in order, with prompts in between and for an empty column", () => {
    const outline = planToOutline(board, 12);
    expect(outline.map((p) => p.beat)).toEqual([...Array(3).fill("beginning"), ...Array(6).fill("middle"), ...Array(3).fill("end")]);
    expect(outline[0]).toMatchObject({ label: "Beginning", startsBeat: true, note: "Meet Nell. The light goes dark" });
    expect(outline[1]?.note).toBe("How does the story start?");
    // The blank card is skipped: two cards share the middle's six pages.
    expect(outline.slice(3, 9).map((p) => p.note)).toEqual([
      "A torn map",
      "What happens in the middle?",
      "What does Nell try first?",
      "The ferry captain",
      "Does it work? What happens instead?",
      "Who helps Nell, or gets in the way?",
    ]);
    expect(outline[9]).toMatchObject({ label: "End", startsBeat: true, note: "How does it end?" });
  });
});
