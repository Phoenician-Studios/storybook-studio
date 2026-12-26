// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flushPendingSaves = vi.fn();
vi.mock("@/lib/editor/pendingSaves", () => ({ flushPendingSaves: () => flushPendingSaves() }));

const { StoryDraft } = await import("./StoryDraft");

const { useStoryDraft } = await import("./useStoryDraft");

// Story drafts in the planner (SS-238, SS-247). Synthetic data only.
const label = { text: "AI helper", kidText: "A computer helped with this." };
const filled = [
  { pageId: "p2", number: 2, words: "Olo hooted." },
  { pageId: "p3", number: 3, words: "Olo flew." },
];

function Draft({ bookId, write, ready }: { bookId: string; write: Parameters<typeof useStoryDraft>[1]; ready: boolean }) {
  const draft = useStoryDraft(bookId, write);
  return <StoryDraft bookId={bookId} view={{ label, demo: false }} state={draft.state} onWrite={() => void draft.start()} onPick={draft.clearFailure} ready={ready} startHref="#board-h" />;
}

// The picked way is kept per book: each test has its own.
let books = 0;
function show(write = vi.fn().mockResolvedValue({ ok: true, filled, missing: [5] }), ready = true, bookId = `book-${++books}`) {
  render(<Draft bookId={bookId} write={write} ready={ready} />);
  return { write, bookId };
}
const askForDraft = () => {
  click(/Draft it with AI/);
  click("Write my pages");
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const picked = (name: RegExp) => screen.getByRole("button", { name }).getAttribute("aria-pressed");

beforeEach(() => {
  flushPendingSaves.mockReset();
  flushPendingSaves.mockResolvedValue(true);
});
afterEach(cleanup);

describe("StoryDraft (SS-238)", () => {
  it("offers writing it yourself and an AI draft side by side, and asks for nothing by itself", () => {
    const { write } = show();
    for (const name of [/Write it myself/, /Draft it with AI/]) expect(picked(name)).toBe("false");
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps the picked way marked, says what comes next, and remembers it when the author comes back (SS-244)", () => {
    const { write, bookId } = show();
    click(/Draft it with AI/);
    expect([picked(/Draft it with AI/), picked(/Write it myself/)]).toEqual(["true", "false"]);
    expect(write).not.toHaveBeenCalled();
    cleanup();
    show(undefined, true, bookId);
    expect(picked(/Draft it with AI/)).toBe("true");
    click(/Write it myself/);
    expect([picked(/Draft it with AI/), picked(/Write it myself/)]).toEqual(["false", "true"]);
    expect(screen.getByRole("link", { name: "Start writing on page 1" }).getAttribute("href")).toBe(`/books/${bookId}/pages/1`);
    expect(screen.queryByRole("button", { name: "Write my pages" })).toBeNull();
  });

  it("without enough story, says so on picking a draft and links to where to add more; no call (SS-244)", () => {
    const { write } = show(undefined, false);
    click(/Draft it with AI/);
    expect(picked(/Draft it with AI/)).toBe("true");
    expect(screen.getByText(/isn’t enough story/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Add more to my story" }).getAttribute("href")).toBe("#board-h");
    expect(screen.queryByRole("button", { name: "Write my pages" })).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it("saves the plan first, then the pages are written: says how many, which are still empty, and labels them", async () => {
    const { write, bookId } = show();
    askForDraft();
    expect(screen.getByText(/Writing your pages/)).toBeTruthy();
    await screen.findByRole("heading", { name: "2 pages have their first words" });
    expect(flushPendingSaves.mock.invocationCallOrder[0]).toBeLessThan(write.mock.invocationCallOrder[0] ?? 0);
    expect(write).toHaveBeenCalledExactlyOnceWith({ bookId });
    expect(screen.getByTestId("ai-helper-label")).toBeTruthy();
    expect(screen.getByText(/no words for page 5 yet/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Read from page 1" }).getAttribute("href")).toBe(`/books/${bookId}/pages/1`);
  });

  it("writes nothing while the plan can't be saved", async () => {
    flushPendingSaves.mockResolvedValue(false);
    const { write } = show();
    askForDraft();
    await screen.findByText(/aren’t available right now/);
    expect(write).not.toHaveBeenCalled();
  });

  it.each([
    ["needs_plan", /isn’t enough story/],
    ["all_written", /Every page already has words/],
    ["unavailable", /aren’t available right now/],
  ] as const)("says why for %s, with both choices still there", async (reason, text) => {
    show(vi.fn().mockResolvedValue({ ok: false, reason }));
    askForDraft();
    await waitFor(() => expect(screen.getByText(text)).toBeTruthy());
    expect(picked(/Draft it with AI/)).toBe("true");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
