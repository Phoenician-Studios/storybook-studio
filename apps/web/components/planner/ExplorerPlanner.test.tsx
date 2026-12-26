// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addCard, emptyExplorerPlan, type ExplorerPlan } from "@/lib/planner/explorer-plan";
import { emptyParentPlan, type ParentPlan } from "@/lib/planner/parent-plan";
import { ExplorerPlanner } from "./ExplorerPlanner";

afterEach(cleanup);

function ids() {
  let n = 0;
  return () => `card-${++n}`;
}
const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.lastCall?.[0] as ExplorerPlan;
/** The board is optional (SS-239), so it starts closed. */
const openBoard = () => fireEvent.click(screen.getByRole("button", { name: "Open the plot board" }));
const column = (name: string) => screen.getByRole("list", { name });

describe("Explorer planner", () => {
  it("keeps what the child types exactly, with browser spelling and autocorrect off", () => {
    const onPlanChange = vi.fn();
    render(<ExplorerPlanner onPlanChange={onPlanChange} newId={ids()} />);
    const name = screen.getByLabelText("Name");
    expect(name.getAttribute("spellcheck")).toBe("false");
    expect(name.getAttribute("autocorrect")).toBe("off");
    fireEvent.change(name, { target: { value: " Nell Hraper " } });
    fireEvent.change(screen.getByLabelText("Where does it happen?"), { target: { value: "a lighthouse" } });
    expect(last(onPlanChange).answers).toMatchObject({ character: { name: " Nell Hraper " }, setting: { place: "a lighthouse" } });
  });

  it("picks a story type with one tap, shows its prompts, and taps again to skip it", () => {
    const onPlanChange = vi.fn();
    render(<ExplorerPlanner onPlanChange={onPlanChange} newId={ids()} />);
    const mystery = screen.getByRole("button", { name: "Mystery" });
    fireEvent.click(mystery);
    expect(mystery.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("What clues are found? Who seems suspicious?")).toBeTruthy();
    fireEvent.click(mystery);
    expect(last(onPlanChange).answers.storyTypes).toEqual([]);
  });

  it("takes more than one story type and shows each one's prompt (SS-226)", () => {
    const onPlanChange = vi.fn();
    render(<ExplorerPlanner onPlanChange={onPlanChange} newId={ids()} />);
    for (const name of ["Valuable lesson", "Superhero", "Supervillain"]) fireEvent.click(screen.getByRole("button", { name }));
    expect(last(onPlanChange).answers.storyTypes).toEqual(["valuable_lesson", "superhero", "supervillain"]);
    for (const name of ["Valuable lesson", "Superhero", "Supervillain"]) expect(screen.getByRole("button", { name }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("What powers does the hero have, and who needs their help?")).toBeTruthy();
    expect(screen.getByText("Who is the villain, and what is their sneaky plan?")).toBeTruthy();
  });

  it("gives every answer but the name a resizable text box, kept exactly as typed (SS-226)", () => {
    const onPlanChange = vi.fn();
    render(<ExplorerPlanner onPlanChange={onPlanChange} newId={ids()} />);
    expect(screen.getByLabelText("Name").tagName).toBe("INPUT");
    for (const label of ["What are they like?", "What do they want?", "Where does it happen?", "When does it happen?"]) {
      const box = screen.getByLabelText(label);
      expect(box.tagName).toBe("TEXTAREA");
      expect(box.className).toContain("resize-y");
      expect(box.getAttribute("spellcheck")).toBe("false");
    }
    fireEvent.change(screen.getByLabelText("What do they want?"), { target: { value: " a dragon\nand a nap " } });
    expect(last(onPlanChange).answers.character.wants).toBe(" a dragon\nand a nap ");
  });

  it("adds, writes, moves and removes cards with buttons, announcing each move", () => {
    const onPlanChange = vi.fn();
    render(<ExplorerPlanner onPlanChange={onPlanChange} newId={ids()} />);
    openBoard();
    fireEvent.click(screen.getByRole("button", { name: "Add card to Beginning" }));
    fireEvent.click(screen.getByRole("button", { name: "Add card to Beginning" }));
    fireEvent.change(screen.getByLabelText("Beginning card 1"), { target: { value: "first" } });
    fireEvent.change(screen.getByLabelText("Beginning card 2"), { target: { value: "second" } });
    fireEvent.click(screen.getByRole("button", { name: "Move Beginning card 2 up" }));
    expect(last(onPlanChange).answers.board.beginning.map((c) => c.text)).toEqual(["second", "first"]);
    // Its up button is gone at the top, so focus moves to the card's text box.
    expect(document.activeElement).toBe(screen.getByLabelText("Beginning card 1"));
    expect(screen.getByLabelText("Beginning card 1")).toHaveProperty("value", "second");
    fireEvent.click(screen.getByRole("button", { name: "Move Beginning card 2 to the next column" }));
    expect(within(column("Middle")).getByLabelText("Middle card 1")).toHaveProperty("value", "first");
    expect(screen.getByText("Card moved to Middle, place 1.").getAttribute("aria-live")).toBe("polite");
    // Focus follows the moved card into its new column.
    expect(document.activeElement).toBe(screen.getByLabelText("Middle card 1"));
    fireEvent.click(screen.getByRole("button", { name: "Remove Middle card 1" }));
    expect(last(onPlanChange).answers.board).toEqual({ beginning: [{ id: "card-2", text: "second" }], middle: [], end: [] });
    // The column is empty now, so focus goes to its "Add card" button.
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add card to Middle" }));
    // No "up" on the first card, no "before" in the first column.
    expect(screen.queryByRole("button", { name: "Move Beginning card 1 up" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move Beginning card 1 to the column before" })).toBeNull();
  });

  it("after removing a card, focus moves to the next card in the column (or the one before)", () => {
    render(<ExplorerPlanner newId={ids()} />);
    openBoard();
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole("button", { name: "Add card to End" }));
    fireEvent.change(screen.getByLabelText("End card 3"), { target: { value: "last" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove End card 1" }));
    expect(document.activeElement).toBe(screen.getByLabelText("End card 1"));
    fireEvent.click(screen.getByRole("button", { name: "Remove End card 2" }));
    expect(document.activeElement).toBe(screen.getByLabelText("End card 1"));
  });

  it("shows what comes next with a character, a place and a kind of story: the plot board is optional (SS-239)", () => {
    render(<ExplorerPlanner newId={ids()} whenReady={() => <p>Ready to make pages</p>} />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Nell" } });
    fireEvent.change(screen.getByLabelText("Where does it happen?"), { target: { value: "a lighthouse" } });
    expect(screen.queryByText("Ready to make pages")).toBeNull();
    expect(screen.getByText(/^To make your pages, add/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mystery" }));
    expect(screen.getByText("Ready to make pages")).toBeTruthy();
    expect(screen.queryByText(/^To make your pages, add/)).toBeNull();
    expect(screen.queryByRole("list", { name: "Beginning" })).toBeNull();
  });

  it("keeps the plot board closed until it's wanted, and open when it has cards", () => {
    render(<ExplorerPlanner newId={ids()} />);
    expect(screen.queryByRole("button", { name: "Add card to Beginning" })).toBeNull();
    openBoard();
    fireEvent.click(screen.getByRole("button", { name: "Add card to Beginning" }));
    fireEvent.click(screen.getByRole("button", { name: "Close the plot board" }));
    expect(screen.queryByRole("textbox", { name: "Beginning card 1" })).toBeNull();
    openBoard();
    expect(screen.getByRole("textbox", { name: "Beginning card 1" })).toBeTruthy();
    cleanup();
    render(<ExplorerPlanner initialPlan={addCard(emptyExplorerPlan, "end", "c1")} newId={ids()} />);
    expect(screen.getByRole("textbox", { name: "End card 1" })).toBeTruthy();
  });

  it("labels a card from an AI storyline, and only that one", () => {
    const board = { beginning: [{ id: "c1", text: "mine" }, { id: "c2", text: "a storm comes", ai: true as const }], middle: [], end: [] };
    render(<ExplorerPlanner initialPlan={{ ...emptyExplorerPlan, answers: { ...emptyExplorerPlan.answers, board } }} newId={ids()} aiLabel={{ text: "AI helper", kidText: "A computer helped with this." }} />);
    const [mine, theirs] = within(column("Beginning")).getAllByRole("listitem");
    expect(within(mine!).queryByTestId("ai-helper-label")).toBeNull();
    expect(within(theirs!).getByTestId("ai-helper-label")).toBeTruthy();
  });

  it("a full plot board is enough too: a named character and words in each part", () => {
    render(<ExplorerPlanner newId={ids()} whenReady={() => <p>Ready to make pages</p>} />);
    openBoard();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Nell" } });
    for (const part of ["Beginning", "Middle", "End"]) {
      expect(screen.queryByText("Ready to make pages")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: `Add card to ${part}` }));
      fireEvent.change(screen.getByLabelText(`${part} card 1`), { target: { value: "words" } });
    }
    expect(screen.getByText("Ready to make pages")).toBeTruthy();
  });

  it("uses kid-sized targets for every button and field the child taps", () => {
    render(<ExplorerPlanner newId={ids()} />);
    openBoard();
    fireEvent.click(screen.getByRole("button", { name: "Add card to Middle" }));
    for (const el of [...screen.getAllByRole("button"), ...screen.getAllByRole("textbox")]) {
      expect(el.className).toMatch(/min-h-(12|14|16|20)|h-12/);
    }
  });
});

describe("Parent board (SS-69)", () => {
  it("shows the templates only on the parent board", () => {
    render(<ExplorerPlanner newId={ids()} />);
    expect(screen.queryByRole("group", { name: /Start from a template/ })).toBeNull();
    cleanup();
    render(<ExplorerPlanner initialPlan={emptyParentPlan} newId={ids()} />);
    const group = screen.getByRole("group", { name: /Start from a template/ });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Bedtime story",
      "First day of school",
      "New sibling",
      "Family history",
      "Memory book",
      "Birthday story",
      "A big first",
      "Family trip",
      "Our pet",
    ]);
  });

  it("a template gives prompts and tips but fills in nothing, and taps again to skip it", () => {
    const onPlanChange = vi.fn();
    render(<ExplorerPlanner initialPlan={emptyParentPlan} onPlanChange={onPlanChange} newId={ids()} />);
    const bedtime = screen.getByRole("button", { name: "Bedtime story" });
    fireEvent.click(bedtime);
    expect(bedtime.getAttribute("aria-pressed")).toBe("true");
    expect(last(onPlanChange)).toEqual({ ...emptyParentPlan, answers: { ...emptyParentPlan.answers, template: "bedtime" } });
    expect(screen.getByText("A gentle adventure: where do they go in their imagination?")).toBeTruthy();
    expect(screen.getByText("Who is the story about? Your child can be the hero.")).toBeTruthy();
    expect(screen.getByLabelText("Name")).toHaveProperty("value", "");
    fireEvent.click(bedtime);
    expect((onPlanChange.mock.lastCall?.[0] as ParentPlan).answers.template).toBeNull();
  });

  it("has no button that writes or generates the book", () => {
    render(<ExplorerPlanner initialPlan={emptyParentPlan} newId={ids()} />);
    fireEvent.click(screen.getByRole("button", { name: "Memory book" }));
    for (const button of screen.getAllByRole("button")) expect(button.textContent ?? "").not.toMatch(/generate|write (it|my|the) (book|story)|make (it|the book) for me/i);
  });
});

describe("The board's pictures (SS-228)", () => {
  const painted = (container: HTMLElement) => [...container.querySelectorAll("[data-painted]")].map((el) => el.getAttribute("data-painted"));

  it("start as sketches, and each part's own answer colours its picture in", () => {
    const { container } = render(<ExplorerPlanner newId={ids()} />);
    openBoard();
    // In page order: the little book, the character, the sky (when), the land (where), and the three parts.
    expect(painted(container)).toEqual(Array(7).fill("false"));
    fireEvent.change(screen.getByLabelText("When does it happen?"), { target: { value: "at dawn" } });
    expect(painted(container)).toEqual(["false", "false", "true", "false", "false", "false", "false"]);
    fireEvent.click(screen.getByRole("button", { name: "Add card to Middle" }));
    expect(painted(container)[5]).toBe("false");
    fireEvent.change(screen.getByLabelText("Middle card 1"), { target: { value: "a storm" } });
    expect(painted(container)[5]).toBe("true");
    fireEvent.change(screen.getByLabelText("Middle card 1"), { target: { value: "  " } });
    expect(painted(container)[5]).toBe("false");
  });

  it("the little book shows only what was typed, as typed, and is hidden from assistive technology", () => {
    const { container } = render(<ExplorerPlanner newId={ids()} />);
    const book = container.querySelector("header > div > [aria-hidden]");
    expect(book?.textContent).toBe("Just for planning. The real cover comes later.");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "nell hraper" } });
    fireEvent.change(screen.getByLabelText("Where does it happen?"), { target: { value: "a lighthosue" } });
    expect(book?.textContent).toBe("nell hrapera lighthosueJust for planning. The real cover comes later.");
  });

  it("every drawing is hidden from assistive technology", () => {
    const { container } = render(<ExplorerPlanner initialPlan={emptyParentPlan} newId={ids()} />);
    openBoard();
    fireEvent.click(screen.getByRole("button", { name: "Add card to End" }));
    fireEvent.click(screen.getByRole("button", { name: "Poems" }));
    for (const svg of container.querySelectorAll("svg")) expect(svg.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it("names the page for a parent and for a child", () => {
    render(<ExplorerPlanner initialPlan={emptyParentPlan} newId={ids()} />);
    expect(screen.getByRole("heading", { level: 1, name: "Write a book for your child" })).toBeTruthy();
    cleanup();
    render(<ExplorerPlanner newId={ids()} />);
    expect(screen.getByRole("heading", { level: 1, name: "Plan your story" })).toBeTruthy();
  });
});
