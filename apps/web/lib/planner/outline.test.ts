import { storyPageCounts } from "@storybook-studio/book-layout";
import { describe, expect, it } from "vitest";
import { pagesPerBeat, planToOutline } from "./outline";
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
      const order = outline.map((p) => juniorSteps.indexOf(p.beat));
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
    for (const page of outline) expect(Object.keys(page).sort()).toEqual(["beat", "note", "position", "startsBeat"]);
  });

  it("works from an empty plan, with prompts only", () => {
    const outline = planToOutline(emptyJuniorPlan, 16);
    expect(outline[0]?.note).toBe("Meet your hero. Who are they?");
    expect(outline.at(-1)?.note).toBe("How does it end?");
  });
});
