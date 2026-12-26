// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flushPendingSaves = vi.fn();
vi.mock("@/lib/editor/pendingSaves", () => ({ flushPendingSaves: () => flushPendingSaves() }));

const { StoryDraft } = await import("./StoryDraft");

// Parent-mode story drafts (SS-238). Synthetic data only.
const label = { text: "AI helper", kidText: "A computer helped with this." };
const drafted = [
  { pageId: "p2", number: 2, words: "Olo hooted." },
  { pageId: "p3", number: 3, words: "Olo flew." },
  { pageId: "p4", number: 4, words: "Olo slept." },
];

// The picked way is kept per book: each test has its own.
let books = 0;
function show(ask = vi.fn().mockResolvedValue({ ok: true, pages: drafted, missing: [5], label }), add = vi.fn().mockResolvedValue({ ok: true, added: true }), ready = true, bookId = `book-${++books}`) {
  render(<StoryDraft bookId={bookId} view={{ label, demo: false }} ask={ask} add={add} ready={ready} startHref="#board-h" />);
  return { ask, add, bookId };
}
const askForDraft = () => {
  click(/Draft it with AI/);
  click("Write my draft");
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const picked = (name: RegExp) => screen.getByRole("button", { name }).getAttribute("aria-pressed");
const review = () => screen.findByRole("heading", { name: "Read your draft" });

beforeEach(() => {
  flushPendingSaves.mockReset();
  flushPendingSaves.mockResolvedValue(true);
});
afterEach(cleanup);

describe("StoryDraft (SS-238)", () => {
  it("offers writing it yourself and an AI draft side by side, and asks for nothing by itself", () => {
    const { ask } = show();
    for (const name of [/Write it myself/, /Draft it with AI/]) expect(picked(name)).toBe("false");
    expect(ask).not.toHaveBeenCalled();
  });

  it("keeps the picked way marked, says what comes next, and remembers it when the author comes back (SS-244)", () => {
    const { ask, bookId } = show();
    click(/Draft it with AI/);
    expect([picked(/Draft it with AI/), picked(/Write it myself/)]).toEqual(["true", "false"]);
    expect(ask).not.toHaveBeenCalled();
    cleanup();
    show(undefined, undefined, true, bookId);
    expect(picked(/Draft it with AI/)).toBe("true");
    click(/Write it myself/);
    expect([picked(/Draft it with AI/), picked(/Write it myself/)]).toEqual(["false", "true"]);
    expect(screen.getByRole("link", { name: "Start writing on page 1" }).getAttribute("href")).toBe(`/books/${bookId}/pages/1`);
    expect(screen.queryByRole("button", { name: "Write my draft" })).toBeNull();
  });

  it("without enough story, says so on picking a draft and links to where to add more; no call (SS-244)", () => {
    const { ask } = show(undefined, undefined, false);
    click(/Draft it with AI/);
    expect(picked(/Draft it with AI/)).toBe("true");
    expect(screen.getByText(/isn’t enough story/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Add more to my story" }).getAttribute("href")).toBe("#board-h");
    expect(screen.queryByRole("button", { name: "Write my draft" })).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it("saves the plan first, shows a labelled draft, and adds only the kept pages as the parent changed them", async () => {
    const { ask, add } = show();
    askForDraft();
    await review();
    expect(flushPendingSaves.mock.invocationCallOrder[0]).toBeLessThan(ask.mock.invocationCallOrder[0] ?? 0);
    expect(screen.getByTestId("ai-helper-label")).toBeTruthy();
    expect(screen.getByText(/no draft for page 5/)).toBeTruthy();
    expect(add).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox", { name: "Page 2" }), { target: { value: " Olo hooted twice. " } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Use the draft for page 3" }));
    click("Add 2 pages to my book");
    await screen.findByRole("heading", { name: "2 pages have their first words" });
    expect(add.mock.calls.map(([input]) => input as unknown)).toEqual([
      { pageId: "p2", text: "Olo hooted twice." },
      { pageId: "p4", text: "Olo slept." },
    ]);
  });

  it("drops the draft without touching the book", async () => {
    const { add } = show();
    askForDraft();
    await review();
    click("Don’t use this draft");
    expect(picked(/Draft it with AI/)).toBe("true");
    expect(add).not.toHaveBeenCalled();
  });

  it("keeps the pages that weren't added when one fails, and counts them all in the end", async () => {
    const add = vi.fn().mockResolvedValueOnce({ ok: true, added: true }).mockResolvedValueOnce({ ok: false, reason: "failed" }).mockResolvedValue({ ok: true, added: true });
    show(undefined, add);
    askForDraft();
    await review();
    click("Add 3 pages to my book");
    await screen.findByRole("alert");
    expect(screen.getAllByRole("textbox")).toHaveLength(2);
    click("Add 2 pages to my book");
    await screen.findByRole("heading", { name: "3 pages have their first words" });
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
    expect(screen.getByRole("button", { name: "Try the draft again" })).toBeTruthy();
  });

  it("warns before leaving with a draft that isn't added", async () => {
    show();
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    askForDraft();
    await review();
    expect(leave()).toBe(true);
  });
});
