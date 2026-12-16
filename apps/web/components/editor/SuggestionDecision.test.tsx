// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const order: string[] = [];
let finishFlush: () => void = () => undefined;
const flushPendingSaves = vi.fn(
  () =>
    new Promise<void>((resolve) => {
      order.push("flush started");
      finishFlush = () => {
        order.push("flush done");
        resolve();
      };
    }),
);
const replacePageWords = vi.fn((text: string) => order.push(`words: ${text}`));
const decideSuggestionAction = vi.fn(async (input: { decision: string }) => {
  order.push(`decide ${input.decision}`);
  return { ok: true as const, text: input.decision === "take" ? "The dragon flew home." : null };
});
const replace = vi.fn((url: string) => order.push(`url ${url}`));
vi.mock("@/lib/editor/pendingSaves", () => ({
  flushPendingSaves: () => flushPendingSaves(),
  replacePageWords: (pageId: string, t: string) => replacePageWords(`${pageId}: ${t}`),
  lockPageWords: (pageId: string) => {
    order.push(`lock ${pageId}`);
    return () => order.push(`unlock ${pageId}`);
  },
}));
vi.mock("@/lib/editor/suggestionActions", () => ({ decideSuggestionAction: (i: { decision: string }) => decideSuggestionAction(i) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: (url: string) => replace(url) }) }));

const { SuggestionDecision } = await import("./SuggestionDecision");

afterEach(() => {
  cleanup();
  order.length = 0;
  for (const fn of [flushPendingSaves, replacePageWords, decideSuggestionAction, replace]) fn.mockClear();
});

describe("SuggestionDecision (SS-90)", () => {
  it("taking new words waits for unsaved words to land, then shows the new words in place, then updates the page", async () => {
    render(<SuggestionDecision bookId="book-a" number={2} pageId="page-1" suggestionId="sug-1" kind="words" canTakeWords />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use these words" }));
    });
    expect(order).toEqual(["lock page-1", "flush started"]);
    await act(async () => {
      finishFlush();
    });
    expect(order).toEqual([
      "lock page-1",
      "flush started",
      "flush done",
      "decide take",
      "words: page-1: The dragon flew home.",
      "url /books/book-a/pages/2?suggestion=used",
      "unlock page-1",
    ]);
  });

  it("after the child moves to another page, a late answer goes only to the page it was for and doesn't navigate back", async () => {
    const { unmount } = render(<SuggestionDecision bookId="book-a" number={2} pageId="page-1" suggestionId="sug-1" kind="words" canTakeWords />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use these words" }));
    });
    unmount();
    await act(async () => {
      finishFlush();
    });
    expect(replacePageWords).toHaveBeenCalledWith("page-1: The dragon flew home.");
    expect(replace).not.toHaveBeenCalled();
    expect(order.at(-1)).toBe("unlock page-1");
  });

  it("dismissing doesn't wait or touch the words", async () => {
    render(<SuggestionDecision bookId="book-a" number={2} pageId="page-1" suggestionId="sug-1" kind="words" canTakeWords />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "No thanks" }));
    });
    expect(flushPendingSaves).not.toHaveBeenCalled();
    expect(replacePageWords).not.toHaveBeenCalled();
    expect(order).toEqual(["decide dismiss", "url /books/book-a/pages/2?suggestion=dismissed"]);
  });

  it("a refused decision says so and leaves the words alone", async () => {
    decideSuggestionAction.mockResolvedValueOnce({ ok: false, reason: "failed" } as never);
    render(<SuggestionDecision bookId="book-a" number={2} pageId="page-1" suggestionId="sug-1" kind="note" canTakeWords={false} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    });
    expect(replacePageWords).not.toHaveBeenCalled();
    expect(replace).toHaveBeenLastCalledWith("/books/book-a/pages/2?suggestion=failed");
  });
});
