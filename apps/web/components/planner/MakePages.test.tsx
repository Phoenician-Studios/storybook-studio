// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import type { StoryPageCount } from "@storybook-studio/book-layout";
import { afterEach, describe, expect, it, vi } from "vitest";
import { juniorCards } from "@/lib/planner/junior-cards";
import { answer, emptyJuniorPlan } from "@/lib/planner/story-plan";
import { MakePages } from "./MakePages";

afterEach(cleanup);

/** MakePages with its count kept by a parent, as SavedPlanner keeps it. */
function Kept(props: { initial: StoryPageCount | null; makePages: Parameters<typeof MakePages>[0]["makePages"] }) {
  const [made, setMade] = useState<StoryPageCount | null>(props.initial);
  const [length, setLength] = useState<StoryPageCount>(16);
  return <MakePages bookId="book-a" plan={plan} made={made} onMade={setMade} length={length} onLength={setLength} makePages={props.makePages} />;
}

let plan = answer(emptyJuniorPlan, "hero", { kind: "typed", text: "Pip" });
for (const card of juniorCards.slice(1)) plan = answer(plan, card.step, { kind: "choice", choiceId: card.choices[0]!.id });

describe("MakePages", () => {
  it("picks a length with one tap and makes that many pages, then shows the outline as notes", async () => {
    const makePages = vi.fn(async () => ({ ok: true, storyPages: 12 }) as const);
    render(<Kept initial={null} makePages={makePages} />);
    const short = screen.getByRole("button", { name: /Short: 12 pages/ });
    expect(screen.getByRole("button", { name: /Medium: 16 pages/ }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(short);
    expect(short.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Make my pages" }));
    await screen.findByRole("heading", { name: "Your 12 pages are ready" });
    expect(makePages).toHaveBeenCalledWith({ bookId: "book-a", storyPages: 12 });
    const items = within(screen.getByRole("list", { name: "Page outline" })).getAllByRole("listitem");
    expect(items).toHaveLength(12);
    expect(items[0]?.textContent).toContain("Meet your hero: Pip. Who are they?");
    expect(within(items[3]!).getByRole("link").getAttribute("href")).toBe("/books/book-a/pages/4");
    expect(screen.getByRole("link", { name: "Start writing" }).getAttribute("href")).toBe("/books/book-a/pages/1");
  });

  it("shows the outline straight away when the pages already exist", () => {
    render(<Kept initial={24} makePages={vi.fn()} />);
    expect(within(screen.getByRole("list", { name: "Page outline" })).getAllByRole("listitem")).toHaveLength(24);
    expect(screen.queryByRole("button", { name: "Make my pages" })).toBeNull();
  });

  it("a parent who may draft gets both ways to start, in place of the one link (SS-238)", () => {
    const storyDraft = { view: { label: { text: "AI helper", kidText: "A computer helped with this." }, demo: false }, ask: vi.fn(), add: vi.fn(), startHref: "#board-h" };
    render(<MakePages bookId="book-a" plan={plan} made={12} onMade={vi.fn()} length={12} onLength={vi.fn()} makePages={vi.fn()} storyDraft={storyDraft} />);
    expect(screen.getByRole("button", { name: /Write it myself/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Draft it with AI/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Start writing" })).toBeNull();
  });

  it("says when the pages couldn't be made, and lets the child try again", async () => {
    const makePages = vi.fn(async () => ({ ok: false, reason: "failed" }) as const);
    render(<Kept initial={null} makePages={makePages} />);
    fireEvent.click(screen.getByRole("button", { name: "Make my pages" }));
    await screen.findByText(/couldn't be made/);
    await waitFor(() => expect(screen.getByRole("button", { name: "Make my pages" }).hasAttribute("disabled")).toBe(false));
  });

  it("uses kid-sized targets", () => {
    render(<Kept initial={null} makePages={vi.fn()} />);
    for (const button of screen.getAllByRole("button")) expect(button.className).toMatch(/min-h-\[(60|96)px\]/);
    cleanup();
    render(<Kept initial={12} makePages={vi.fn()} />);
    for (const link of screen.getAllByRole("link")) expect(link.className).toMatch(/min-h-(12|\[60px\])/);
  });
});
