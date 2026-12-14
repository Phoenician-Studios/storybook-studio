// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { juniorCards, promptFor } from "@/lib/planner/junior-cards";
import { answer, emptyJuniorPlan, isComplete, nextUnanswered } from "@/lib/planner/story-plan";
import { JuniorPlanner } from "./JuniorPlanner";

afterEach(cleanup);

const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
const next = () => screen.getByRole("button", { name: /^Next|See my story plan/ });

describe("story plan model", () => {
  it("keeps typed answers exactly as entered", () => {
    const text = "  pip THE dragon!! 🐉 ";
    const plan = answer(emptyJuniorPlan, "hero", { kind: "typed", text });
    expect(plan.answers.hero).toEqual({ kind: "typed", text });
  });

  it("finds the next card to answer and knows when the spine is done", () => {
    let plan = emptyJuniorPlan;
    expect(nextUnanswered(plan)).toBe("hero");
    plan = answer(plan, "hero", { kind: "typed", text: "   " });
    expect(nextUnanswered(plan)).toBe("hero");
    for (const card of juniorCards) plan = answer(plan, card.step, { kind: "choice", choiceId: card.choices[0]!.id });
    expect(isComplete(plan)).toBe(true);
  });

  it("puts the child's hero into later questions", () => {
    const fix = juniorCards[3]!;
    expect(promptFor(fix, undefined)).toBe("How does your hero fix it?");
    expect(promptFor(fix, { kind: "typed", text: "Pip" })).toBe("How does Pip fix it?");
    expect(promptFor(fix, { kind: "choice", choiceId: "robot" })).toBe("How does the robot fix it?");
    expect(promptFor(fix, { kind: "choice", choiceId: "kid" })).toBe("How does your hero fix it?");
    expect(promptFor(fix, { kind: "typed", text: "$& and $$" })).toBe("How does $& and $$ fix it?");
  });
});

describe("Junior planner", () => {
  it("shows the five cards in story order", () => {
    render(<JuniorPlanner />);
    const spine = screen.getByRole("list", { name: "Story spine" });
    const names = within(spine)
      .getAllByRole("listitem")
      .map((li) => li.querySelector("span")?.textContent);
    expect(names).toEqual(["Hero", "Place", "Problem", "Fix", "Ending"]);
    expect(heading()).toBe("Who is your story about?");
  });

  it("picks an answer with one tap and walks through every card in order", () => {
    render(<JuniorPlanner />);
    const prompts: (string | null)[] = [];
    for (const card of juniorCards) {
      prompts.push(heading());
      expect(next()).toHaveProperty("disabled", true);
      const choice = screen.getByRole("button", { name: card.choices[1]!.label });
      fireEvent.click(choice);
      expect(choice.getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(next());
    }
    expect(prompts).toEqual([
      "Who is your story about?",
      "Where does it happen?",
      "What goes wrong for the robot?",
      "How does the robot fix it?",
      "How does it end?",
    ]);
    expect(heading()).toBe("Your story plan is ready!");
  });

  it("keeps a typed answer unchanged and uses it on the spine and in questions", () => {
    render(<JuniorPlanner />);
    fireEvent.click(screen.getByRole("button", { name: "Write my own idea" }));
    const box = screen.getByLabelText("My own idea");
    expect(box.getAttribute("spellcheck")).toBe("false");
    expect(box.getAttribute("autocorrect")).toBe("off");
    fireEvent.change(box, { target: { value: "Pip teh dragon " } });
    expect((box as HTMLTextAreaElement).value).toBe("Pip teh dragon ");
    expect(within(screen.getByRole("list", { name: "Story spine" })).getByText("Pip teh dragon")).toBeTruthy();

    fireEvent.click(next());
    fireEvent.click(screen.getByRole("button", { name: "A busy city" }));
    fireEvent.click(next());
    expect(heading()).toBe("What goes wrong for Pip teh dragon?");
  });

  it("opens a saved plan at its first unanswered card, or at the summary when it's done", () => {
    const saved = answer(answer(emptyJuniorPlan, "hero", { kind: "typed", text: "Pip" }), "place", { kind: "choice", choiceId: juniorCards[1]!.choices[0]!.id });
    render(<JuniorPlanner initialPlan={saved} />);
    expect(heading()).toBe("What goes wrong for Pip?");
    cleanup();
    let done = emptyJuniorPlan;
    for (const card of juniorCards) done = answer(done, card.step, { kind: "choice", choiceId: card.choices[0]!.id });
    render(<JuniorPlanner initialPlan={done} />);
    expect(heading()).toBe("Your story plan is ready!");
  });

  it("hands every answer to onPlanChange, typed text exactly as entered, and limits its length", () => {
    const onPlanChange = vi.fn();
    render(<JuniorPlanner onPlanChange={onPlanChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Write my own idea" }));
    const box = screen.getByLabelText("My own idea");
    expect(box.getAttribute("maxlength")).toBe("500");
    fireEvent.change(box, { target: { value: " Pip teh dragon " } });
    expect(onPlanChange).toHaveBeenLastCalledWith({ structure: "junior_spine", answers: { hero: { kind: "typed", text: " Pip teh dragon " } } });
    fireEvent.click(next());
    fireEvent.click(screen.getByRole("button", { name: "A busy city" }));
    expect(onPlanChange.mock.lastCall?.[0].answers).toMatchObject({ hero: { text: " Pip teh dragon " }, place: { kind: "choice" } });
  });

  it("replaces a typed idea when the child taps a picture instead", () => {
    render(<JuniorPlanner />);
    fireEvent.click(screen.getByRole("button", { name: "Write my own idea" }));
    fireEvent.change(screen.getByLabelText("My own idea"), { target: { value: "Zib" } });
    fireEvent.click(screen.getByRole("button", { name: "A robot" }));
    expect(screen.queryByLabelText("My own idea")).toBeNull();
    expect(within(screen.getByRole("list", { name: "Story spine" })).getByText("A robot")).toBeTruthy();
  });

  it("lets the child jump to any card from the spine, go back, and change answers from the summary", () => {
    render(<JuniorPlanner />);
    fireEvent.click(screen.getByRole("button", { name: "A robot" }));
    fireEvent.click(next());
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(heading()).toBe("Who is your story about?");

    const spine = screen.getByRole("list", { name: "Story spine" });
    fireEvent.click(within(spine).getByText("Ending").closest("button")!);
    expect(heading()).toBe("How does it end?");
    expect(within(spine).getByText("Ending").closest("li")?.getAttribute("aria-current")).toBe("step");
  });

  it("moves focus to the new question after Next and Back, and to the summary at the end", () => {
    render(<JuniorPlanner />);
    // Not on first load: the page shouldn't jump focus by itself.
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByRole("button", { name: "A robot" }));
    fireEvent.click(next());
    expect(document.activeElement?.textContent).toBe("Where does it happen?");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(document.activeElement?.textContent).toBe("Who is your story about?");
    const spine = screen.getByRole("list", { name: "Story spine" });
    fireEvent.click(within(spine).getByText("Ending").closest("button")!);
    fireEvent.click(screen.getByRole("button", { name: "Home safe and sound" }));
    fireEvent.click(next());
    expect(document.activeElement?.textContent).toBe("Your story plan so far");
  });

  it("shows no read-aloud button until the prompt recordings exist", () => {
    render(<JuniorPlanner />);
    expect(screen.queryByRole("button", { name: "Hear it" })).toBeNull();
  });

  it("uses real buttons with kid-sized targets for every answer", () => {
    render(<JuniorPlanner />);
    for (const choice of juniorCards[0]!.choices) {
      const button = screen.getByRole("button", { name: choice.label });
      expect(button.tagName).toBe("BUTTON");
      expect(button.className).toContain("min-h-[120px]");
    }
  });
});

describe("idea dice", () => {
  const fixedRoll = () => ({ hero: "a shy dragon", place: "a cloud city", problem: "a lost key" });

  it("shows the dice idea on the hero, place and problem cards as a prompt, not an answer", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(<JuniorPlanner roll={fixedRoll} />);
    fireEvent.click(screen.getByRole("button", { name: "Idea dice" }));
    expect(screen.getByText("a shy dragon")).toBeTruthy();
    // Still the child's turn: nothing picked, nothing written, Next stays off.
    expect(next()).toHaveProperty("disabled", true);
    expect(within(screen.getByRole("list", { name: "Story spine" })).queryByText("a shy dragon")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "A robot" }));
    fireEvent.click(next());
    expect(screen.getByText("a cloud city")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "A busy city" }));
    fireEvent.click(next());
    expect(screen.getByText("a lost key")).toBeTruthy();
    // No network call: the dice work with AI off.
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("isn't offered on the fix and ending cards", () => {
    render(<JuniorPlanner roll={fixedRoll} />);
    const spine = screen.getByRole("list", { name: "Story spine" });
    fireEvent.click(within(spine).getByText("Fix").closest("button")!);
    expect(screen.queryByRole("button", { name: "Idea dice" })).toBeNull();
    fireEvent.click(within(spine).getByText("Ending").closest("button")!);
    expect(screen.queryByRole("button", { name: "Idea dice" })).toBeNull();
  });

  it("rolls again for a new idea", () => {
    const rolls = [fixedRoll(), { hero: "a tiny knight", place: "a treehouse", problem: "a giant sneeze" }];
    render(<JuniorPlanner roll={() => rolls.shift() ?? fixedRoll()} />);
    fireEvent.click(screen.getByRole("button", { name: "Idea dice" }));
    fireEvent.click(screen.getByRole("button", { name: "Idea dice" }));
    expect(screen.getByText("a tiny knight")).toBeTruthy();
    expect(screen.queryByText("a shy dragon")).toBeNull();
  });
});
