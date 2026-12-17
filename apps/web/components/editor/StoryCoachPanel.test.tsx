// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flushPendingSaves = vi.fn();
vi.mock("@/lib/editor/pendingSaves", () => ({ flushPendingSaves: () => flushPendingSaves() }));

const { StoryCoachPanel } = await import("./StoryCoachPanel");

// Synthetic data only.
const label = { text: "AI helper", kidText: "A computer helped with this." };

function question(text: string) {
  return { ok: true as const, question: { text, label } };
}

beforeEach(() => {
  flushPendingSaves.mockReset();
  flushPendingSaves.mockResolvedValue(true);
});
afterEach(() => cleanup());

describe("StoryCoachPanel (SS-77)", () => {
  it("opens with a 'Help me' button, says it is a computer helper, and has no text box or chat", () => {
    const ask = vi.fn();
    render(<StoryCoachPanel pageId="page-1" label={label} ask={ask} />);
    expect(screen.getByRole("heading", { name: "Story Coach" })).toBeTruthy();
    expect(screen.getByText(/computer helper, not a person/)).toBeTruthy();
    expect(screen.getByText(/The coach only asks\. You write the story\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Help me" })).toBeTruthy();
    expect(screen.getAllByTestId("ai-helper-label")).toHaveLength(1);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.querySelector("input, textarea, [contenteditable]")).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it("'Help me' saves the page's words first, then shows the question with its AI label, and offers another", async () => {
    const ask = vi.fn().mockResolvedValueOnce(question("What does the castle smell like?")).mockResolvedValueOnce(question("Who lives in the castle?"));
    render(<StoryCoachPanel pageId="page-1" label={label} ask={ask} />);
    fireEvent.click(screen.getByRole("button", { name: "Help me" }));
    await waitFor(() => expect(screen.getByTestId("story-coach-question").textContent).toBe("What does the castle smell like?"));
    expect(flushPendingSaves).toHaveBeenCalledTimes(1);
    expect(flushPendingSaves.mock.invocationCallOrder[0]).toBeLessThan(ask.mock.invocationCallOrder[0] ?? 0);
    // The page only: no words or history go from the browser.
    expect(ask).toHaveBeenCalledWith({ pageId: "page-1" });
    expect(screen.getByText("A computer helped with this.")).toBeTruthy();
    expect(screen.getAllByTestId("ai-helper-label")).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Ask me another" }));
    await waitFor(() => expect(screen.getByTestId("story-coach-question").textContent).toBe("Who lives in the castle?"));
    expect(ask).toHaveBeenLastCalledWith({ pageId: "page-1" });
  });

  it("says the coach isn't available right now when the server refuses, fails or the coach stands down, without saying why", async () => {
    const ask = vi.fn().mockResolvedValueOnce({ ok: false, reason: "unavailable" }).mockRejectedValueOnce(new Error("network"));
    render(<StoryCoachPanel pageId="page-1" label={label} ask={ask} />);
    fireEvent.click(screen.getByRole("button", { name: "Help me" }));
    await waitFor(() => expect(screen.getByText(/The coach isn’t available right now/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Help me" }));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(screen.getByText(/The coach isn’t available right now/)).toBeTruthy();
    expect(screen.queryByTestId("story-coach-question")).toBeNull();
  });

  it("doesn't ask when the page's words couldn't be saved: the server would see older words", async () => {
    flushPendingSaves.mockResolvedValue(false);
    const ask = vi.fn();
    render(<StoryCoachPanel pageId="page-1" label={label} ask={ask} />);
    fireEvent.click(screen.getByRole("button", { name: "Help me" }));
    await waitFor(() => expect(screen.getByText(/The coach isn’t available right now/)).toBeTruthy());
    expect(ask).not.toHaveBeenCalled();
  });

  it("asks the child to write a few words first when the page is empty", async () => {
    const ask = vi.fn().mockResolvedValue({ ok: false, reason: "needs_words" });
    render(<StoryCoachPanel pageId="page-1" label={label} ask={ask} />);
    fireEvent.click(screen.getByRole("button", { name: "Help me" }));
    await waitFor(() => expect(screen.getByText(/Write a few words on your page first/)).toBeTruthy());
  });

  it("has a kid-sized button", () => {
    render(<StoryCoachPanel pageId="page-1" label={label} ask={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Help me" }).className).toContain("min-h-14");
  });
});
