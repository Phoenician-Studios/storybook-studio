// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boardColumns, emptyExplorerPlan, setCharacter, setSetting, toggleStoryType, type ExplorerPlan } from "@/lib/planner/explorer-plan";
import type { PlannerPlan } from "@/lib/planner/plans";
import type { StorylinesResult, StorylinesView, StorylineView } from "@/lib/storylines/types";

// AI storylines in the planner (SS-239): pick one whole, or mix parts of several. Synthetic data only.

vi.mock("@/lib/planner/actions", () => ({ saveStoryPlanAction: vi.fn(), makeOutlinePagesAction: vi.fn() }));
vi.mock("@/lib/pageIdeas/actions", () => ({ loadPageIdeasAction: vi.fn(async () => null), askPageIdeasAction: vi.fn(), choosePageIdeasAction: vi.fn() }));
vi.mock("@/lib/storylines/actions", () => ({ askStorylinesAction: vi.fn() }));
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const { SavedPlanner } = await import("./SavedPlanner");

afterEach(cleanup);

const view: StorylinesView = { label: { text: "AI helper", kidText: "A computer helped with this." }, canAsk: true, demo: false };
const story = (name: string): StorylineView => ({ title: `The ${name}`, parts: { beginning: [`${name} one`], middle: [`${name} two`, `${name} three`, `${name} four`], end: [`${name} five`] } });
const basics = toggleStoryType(setSetting(setCharacter(emptyExplorerPlan, "name", "Pip"), "place", "a cave"), "funny");

function planner({ plan = basics as ExplorerPlan, pageCount = 12 as 12 | null, answers = [["bell", "boot", "drum"]], result, storylines = view }: { plan?: ExplorerPlan; pageCount?: 12 | null; answers?: string[][]; result?: StorylinesResult; storylines?: StorylinesView } = {}) {
  const order: string[] = [];
  const saved: PlannerPlan[] = [];
  let asked = 0;
  const save = vi.fn(async (input: { plan: PlannerPlan }) => {
    order.push("save");
    saved.push(input.plan);
    return { ok: true } as const;
  });
  const makePages = vi.fn(async (input: { bookId: string; storyPages: 12 | 16 | 24 }) => {
    order.push("pages");
    return { ok: true, storyPages: input.storyPages } as const;
  });
  const ask = vi.fn(async (): Promise<StorylinesResult> => {
    order.push("ask");
    return result ?? { ok: true, storylines: (answers[Math.min(asked++, answers.length - 1)] ?? []).map(story) };
  });
  render(<SavedPlanner bookId="book-a" initialPlan={plan} pageCount={pageCount} save={save} makePages={makePages} storylines={storylines} askForStorylines={ask} />);
  return { order, saved, makePages, ask };
}
const askButton = () => screen.getByRole("button", { name: /^Show me (storylines|different ones)$/ });
const cardOf = (title: string) => within(screen.getByRole("heading", { name: title }).closest("li")!);
const part = (title: string, name: RegExp) => cardOf(title).getByRole("button", { name });
const board = () => boardColumns.map((column) => [...document.querySelectorAll<HTMLTextAreaElement>(`[aria-label^="${column[0]!.toUpperCase()}${column.slice(1)} card "]`)].map((box) => box.value));
async function askNow() {
  await act(async () => {
    fireEvent.click(askButton());
  });
  await screen.findByRole("list", { name: "Storylines" });
}

describe("asking", () => {
  it("waits for a character, a place and a kind of story", () => {
    planner({ plan: setCharacter(basics, "name", "") });
    expect(askButton()).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Pip" } });
    expect(askButton()).toHaveProperty("disabled", false);
  });

  it("saves the latest answers, makes the pages at the length picked, then asks; nothing is picked yet", async () => {
    const { order, saved, makePages } = planner({ pageCount: null });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Pippa" } });
    fireEvent.click(screen.getByRole("button", { name: /Long: 24 pages/ }));
    await askNow();
    expect(order).toEqual(["save", "pages", "ask"]);
    expect((saved[0] as ExplorerPlan).answers.character.name).toBe("Pippa");
    expect(makePages).toHaveBeenCalledWith({ bookId: "book-a", storyPages: 24 });
    expect(screen.getAllByRole("button", { name: /^Use this whole story/ })).toHaveLength(3);
    expect(screen.queryAllByRole("button", { name: /In my mix/ })).toHaveLength(0);
    expect(within(screen.getByRole("list", { name: "Storylines" })).getAllByRole("button", { pressed: false })).toHaveLength(9);
    expect(screen.queryByText(/How long is your book/)).toBeNull();
  });

  it("asks for the length in one place, and pages can still be made with no storyline", () => {
    planner({ pageCount: null });
    expect(screen.getAllByRole("button", { name: /Medium: 16 pages/ })).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Or start from a blank page" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Make my pages" })).toBeTruthy();
  });

  it("a full plot board without a place or a kind of story still picks its length", () => {
    const board = { beginning: [{ id: "a", text: "one" }], middle: [{ id: "b", text: "two" }], end: [{ id: "c", text: "three" }] };
    const named = setCharacter(emptyExplorerPlan, "name", "Pip");
    planner({ plan: { ...named, answers: { ...named.answers, board } }, pageCount: null });
    expect(screen.getByRole("button", { name: "Make my pages" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Long: 24 pages/ })).toHaveLength(1);
  });

  it("says why when nothing comes back, and lets the author ask again", async () => {
    planner({ result: { ok: false, reason: "none" } });
    fireEvent.click(askButton());
    await screen.findByText("No storylines came back this time. You can try again.");
    expect(askButton()).toHaveProperty("disabled", false);
  });

  it("isn't there when this person can't ask", () => {
    planner({ storylines: { ...view, canAsk: false } });
    expect(screen.queryByRole("button", { name: "Show me storylines" })).toBeNull();
  });
});

describe("picking and choosing", () => {
  it("a whole storyline lands on the plot board as labelled cards the author can change", async () => {
    const { saved } = planner();
    await askNow();
    fireEvent.click(cardOf("The boot").getByRole("button", { name: /^Use this whole story/ }));
    expect(board()).toEqual([["boot one"], ["boot two", "boot three", "boot four"], ["boot five"]]);
    fireEvent.change(screen.getByLabelText("End card 1"), { target: { value: "boot five and cake" } });
    await waitFor(() => expect(saved).toHaveLength(1), { timeout: 3000 });
    expect((saved[0] as ExplorerPlan).answers.board.end).toEqual([expect.objectContaining({ text: "boot five and cake", ai: true })]);
    expect(within(screen.getByRole("list", { name: "End" })).getByTestId("ai-helper-label")).toBeTruthy();
  });

  it("mixes parts of different storylines, even from different rounds", async () => {
    planner({ answers: [["bell", "boot", "drum"], ["kite", "lamp", "mop"]] });
    await askNow();
    fireEvent.click(part("The bell", /^Beginning/));
    fireEvent.click(part("The drum", /^Middle/));
    fireEvent.click(part("The boot", /^Middle/));
    expect(part("The drum", /^Middle/).getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      fireEvent.click(askButton());
    });
    fireEvent.click(part("The mop", /^End/));
    const mix = within(screen.getByRole("group", { name: "Your mix" }));
    expect(mix.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Beginning from The bell", "Middle from The boot", "End from The mop"]);
    fireEvent.click(mix.getByRole("button", { name: "Use my mix" }));
    expect(board()).toEqual([["bell one"], ["boot two", "boot three", "boot four"], ["mop five"]]);
    expect(screen.queryByRole("group", { name: "Your mix" })).toBeNull();
  });

  it("a second pick replaces the first, but never a card the author changed", async () => {
    planner();
    await askNow();
    fireEvent.click(cardOf("The bell").getByRole("button", { name: /^Use this whole story/ }));
    fireEvent.change(screen.getByLabelText("Beginning card 1"), { target: { value: "my own start" } });
    fireEvent.click(cardOf("The drum").getByRole("button", { name: /^Use this whole story/ }));
    expect(board()).toEqual([["my own start", "drum one"], ["drum two", "drum three", "drum four"], ["drum five"]]);
  });

  it("tapping a part again takes it out of the mix", async () => {
    planner();
    await askNow();
    fireEvent.click(part("The bell", /^End/));
    fireEvent.click(part("The bell", /^End/));
    expect(screen.queryByRole("group", { name: "Your mix" })).toBeNull();
  });

  it("uses kid-sized targets", async () => {
    planner({ pageCount: null });
    await askNow();
    fireEvent.click(part("The bell", /^End/));
    const panel = within(screen.getByRole("region", { name: "Pick your storyline" }));
    for (const el of panel.getAllByRole("button")) expect(el.className).toMatch(/min-h-(14|\[60px\]|\[96px\])/);
  });
});
