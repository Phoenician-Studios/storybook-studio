// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerPendingSave } from "@/lib/editor/pendingSaves";
import type { PageIdeasChoiceInput, PageIdeasResult, PageIdeasView } from "@/lib/pageIdeas/types";
import { answer, emptyJuniorPlan } from "@/lib/planner/story-plan";
import { MakePages } from "./MakePages";
import type { WriteStoryDraft } from "./useStoryDraft";

// AI page ideas in the planner (SS-234). Synthetic plan and ideas only.

afterEach(cleanup);

const plan = answer(emptyJuniorPlan, "hero", { kind: "typed", text: "Pip" });
const ideas = Array.from({ length: 12 }, (_, i) => `Pip finds clue ${i + 1}. Where does it lead?`);
const label = { text: "AI helper", kidText: "A computer helped with this." };
const canAsk: PageIdeasView = { label, canAsk: true, demo: false, offered: null, chosen: null };
const offered = { id: "offer-1", ideas };

function Planner({ initial, ask, choose, write }: { write?: WriteStoryDraft;  initial?: PageIdeasView; ask?: () => Promise<PageIdeasResult>; choose?: (input: PageIdeasChoiceInput) => Promise<PageIdeasResult> }) {
  const [view, setView] = useState(initial);
  const unused = async () => ({ ok: false, reason: "unavailable" }) as const;
  return (
    <MakePages
      bookId="book-a"
      plan={plan}
      made={12} length={12} onLength={vi.fn()}
      onMade={vi.fn()}
      makePages={vi.fn()}
      ideas={view && { view, onChange: (state) => setView({ ...view, ...state }), ask: ask ?? unused, choose: choose ?? unused }}
      storyDraft={write && { view: { label, demo: false }, write, startHref: "#board-h" }}
    />
  );
}

const items = () => within(screen.getByRole("list", { name: "Page outline" })).getAllByRole("listitem");

describe("AI page ideas in the outline", () => {
  it("isn't there unless the server offers it", () => {
    render(<Planner />);
    expect(screen.queryByRole("button", { name: "Get page ideas" })).toBeNull();
    expect(screen.queryByText("AI helper")).toBeNull();
  });

  it("asks, shows labelled ideas next to the author's own card, and uses them only when told to", async () => {
    const ask = vi.fn(async () => ({ ok: true, offered, chosen: null }) as const);
    const choose = vi.fn(async () => ({ ok: true, offered: null, chosen: ideas }) as const);
    render(<Planner initial={canAsk} ask={ask} choose={choose} />);
    fireEvent.click(screen.getByRole("button", { name: "Get page ideas" }));
    await screen.findByRole("heading", { name: "Do you want these ideas?" });
    expect(ask).toHaveBeenCalledWith({ bookId: "book-a" });
    expect(choose).not.toHaveBeenCalled();
    expect(items()[0]?.textContent).toContain("Meet your hero: Pip.");
    expect(items()[0]?.textContent).toContain(ideas[0]);
    for (const item of items()) expect(within(item).getByTestId("ai-helper-label")).toBeTruthy();

    // Neither answer is picked for the author, and both look the same.
    const use = screen.getByRole("button", { name: "Use these ideas" });
    expect(use.className).toBe(screen.getByRole("button", { name: "Keep my own plan" }).className);
    expect(use.className).toContain("min-h-[60px]");
    fireEvent.click(use);
    await screen.findByRole("heading", { name: "Your pages have ideas" });
    expect(choose).toHaveBeenCalledWith({ bookId: "book-a", choice: "use", offerId: "offer-1" });
  });

  it("keeping their own plan brings the outline back without any idea", async () => {
    const choose = vi.fn(async () => ({ ok: true, offered: null, chosen: null }) as const);
    render(<Planner initial={{ ...canAsk, offered }} choose={choose} />);
    fireEvent.click(screen.getByRole("button", { name: "Keep my own plan" }));
    await screen.findByRole("button", { name: "Get page ideas" });
    expect(choose).toHaveBeenCalledWith({ bookId: "book-a", choice: "keep_mine" });
    expect(screen.queryByText(ideas[0]!)).toBeNull();
  });

  it("ideas in use can be dropped even when no new ones can be asked for", async () => {
    const choose = vi.fn(async () => ({ ok: true, offered: null, chosen: null }) as const);
    render(<Planner initial={{ ...canAsk, canAsk: false, chosen: ideas }} choose={choose} />);
    expect(screen.queryByRole("button", { name: "Get new ideas" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Go back to my own plan" }));
    await vi.waitFor(() => expect(screen.queryByText(ideas[0]!)).toBeNull());
    expect(choose).toHaveBeenCalledWith({ bookId: "book-a", choice: "remove" });
  });

  it("says why there are no ideas, and doesn't ask while the plan isn't saved", async () => {
    const ask = vi.fn(async () => ({ ok: false, reason: "needs_plan" }) as const);
    render(<Planner initial={canAsk} ask={ask} />);
    fireEvent.click(screen.getByRole("button", { name: "Get page ideas" }));
    await screen.findByText(/Add a few more cards/);
    const unregister = registerPendingSave(async () => false);
    fireEvent.click(screen.getByRole("button", { name: "Get page ideas" }));
    await screen.findByText(/aren’t available right now/);
    unregister();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("where AI can write the pages, using the ideas writes them in the same tap, or leaves the words to the author (SS-247)", async () => {
    const write = vi.fn(async () => ({ ok: true, filled: [{ pageId: "p1", number: 1, words: "Pip dug." }], missing: [] }) as const);
    const choose = vi.fn(async () => ({ ok: true, offered: null, chosen: ideas }) as const);
    render(<Planner initial={{ ...canAsk, offered }} choose={choose} write={write} />);
    fireEvent.click(screen.getByRole("button", { name: "Use these ideas and write my pages" }));
    await screen.findByRole("heading", { name: "1 page has its first words" });
    expect(choose).toHaveBeenCalledExactlyOnceWith({ bookId: "book-a", choice: "use", offerId: "offer-1" });
    expect(write).toHaveBeenCalledExactlyOnceWith({ bookId: "book-a" });

    cleanup();
    write.mockClear();
    render(<Planner initial={{ ...canAsk, offered }} choose={choose} write={write} />);
    fireEvent.click(screen.getByRole("button", { name: "Use the ideas, I’ll write the words" }));
    await screen.findByRole("heading", { name: "Your pages have ideas" });
    expect(write).not.toHaveBeenCalled();

    // Ideas that couldn't be put in use write nothing.
    cleanup();
    render(<Planner initial={{ ...canAsk, offered }} write={write} />);
    fireEvent.click(screen.getByRole("button", { name: "Use these ideas and write my pages" }));
    await screen.findByText(/Page ideas aren’t available/);
    expect(write).not.toHaveBeenCalled();
  });
});
