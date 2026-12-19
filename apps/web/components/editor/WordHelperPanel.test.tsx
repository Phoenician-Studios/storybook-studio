// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AcceptWordSuggestionResult, WordHelperActionResult } from "@/lib/wordHelper/types";

// The word helper panel (SS-78). The server actions are fakes; the words are
// made-up sentences. What matters: nothing changes without the child's tap on
// "Use", each offer needs its own tap, and a tap is logged before the word
// is swapped.

const flushPendingSaves = vi.fn();
vi.mock("@/lib/editor/pendingSaves", () => ({ flushPendingSaves: () => flushPendingSaves() }));

const { WordHelperPanel, offerSentence } = await import("./WordHelperPanel");

const label = { text: "AI helper", kidText: "A computer helped with this." };
const offers: WordHelperActionResult = {
  ok: true,
  kind: "suggestions",
  suggestions: [
    { from: "big", to: "enormous" },
    { from: "said", to: "whispered" },
  ],
  label,
};

function setup(result: WordHelperActionResult = offers, accepted: AcceptWordSuggestionResult = { ok: true }, swaps = true) {
  const ask = vi.fn(async () => result);
  const accept = vi.fn(async () => accepted);
  const onUse = vi.fn(() => swaps);
  render(<WordHelperPanel pageId="page-1" label={label} ask={ask} accept={accept} onUse={onUse} />);
  return { ask, accept, onUse };
}

beforeEach(() => {
  flushPendingSaves.mockReset();
  flushPendingSaves.mockResolvedValue(true);
});
afterEach(() => cleanup());

describe("WordHelperPanel (SS-78)", () => {
  it("opens with two large buttons, says it is a computer helper, has no text box, and asks nothing until tapped", () => {
    const { ask, accept, onUse } = setup();
    for (const name of ["Check my spelling", "Find a stronger word"]) {
      expect(screen.getByRole("button", { name }).className).toContain("min-h-14");
    }
    expect(screen.getByText(/I’m a computer helper, not a person/)).toBeTruthy();
    expect(screen.getByTestId("ai-helper-label").textContent).toContain("AI helper");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(ask).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
    expect(onUse).not.toHaveBeenCalled();
  });

  it("saves the page's words first, then asks for the kind tapped with the page only", async () => {
    const { ask } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Find a stronger word" }));
    await waitFor(() => expect(ask).toHaveBeenCalledWith({ pageId: "page-1", kind: "stronger" }));
    expect(flushPendingSaves).toHaveBeenCalledTimes(1);
    cleanup();
    const second = setup();
    fireEvent.click(screen.getByRole("button", { name: "Check my spelling" }));
    await waitFor(() => expect(second.ask).toHaveBeenCalledWith({ pageId: "page-1", kind: "spelling" }));
  });

  it("doesn't ask when the page's words couldn't be saved", async () => {
    flushPendingSaves.mockResolvedValue(false);
    const { ask } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Check my spelling" }));
    await screen.findByText(/isn’t available right now/);
    expect(ask).not.toHaveBeenCalled();
  });

  it("shows each offer with the AI label and its own Use and Keep mine, and applies nothing by itself", async () => {
    const { accept, onUse } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Find a stronger word" }));
    expect(await screen.findAllByTestId("word-offer")).toHaveLength(2);
    expect(screen.getByText("A computer helped with this.")).toBeTruthy();
    for (const name of ["Use “enormous”", "Use “whispered”"]) {
      expect(screen.getByRole("button", { name }).className).toContain("min-h-[52px]");
    }
    expect(screen.getAllByRole("button", { name: "Keep mine" })).toHaveLength(2);
    // Offers arrived; nothing was logged or changed.
    expect(accept).not.toHaveBeenCalled();
    expect(onUse).not.toHaveBeenCalled();
  });

  it("one tap on Use logs that tap, then swaps only that word; the other offer still waits for its own tap", async () => {
    const order: string[] = [];
    const { accept, onUse } = setup();
    accept.mockImplementation(async () => (order.push("logged"), { ok: true }));
    onUse.mockImplementation(() => (order.push("swapped"), true));
    fireEvent.click(screen.getByRole("button", { name: "Find a stronger word" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use “enormous”" }));
    await screen.findByText("You changed it to “enormous”.");
    expect(order).toEqual(["logged", "swapped"]);
    expect(accept).toHaveBeenCalledWith({ pageId: "page-1" });
    expect(onUse).toHaveBeenCalledTimes(1);
    expect(onUse).toHaveBeenCalledWith("big", "enormous");
    expect(screen.getByRole("button", { name: "Use “whispered”" })).toBeTruthy();
  });

  it("Keep mine changes nothing and logs nothing", async () => {
    const { accept, onUse } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Find a stronger word" }));
    fireEvent.click((await screen.findAllByRole("button", { name: "Keep mine" }))[0]!);
    expect(await screen.findByText("You kept “big”.")).toBeTruthy();
    expect(accept).not.toHaveBeenCalled();
    expect(onUse).not.toHaveBeenCalled();
  });

  it("if the tap can't be logged, the word is not changed", async () => {
    const { onUse } = setup(offers, { ok: false, reason: "unavailable" });
    fireEvent.click(screen.getByRole("button", { name: "Find a stronger word" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use “enormous”" }));
    await screen.findByText(/can’t do that right now\. Your words are the same/);
    expect(onUse).not.toHaveBeenCalled();
  });

  it("says so when the word couldn't go on the page (it is gone, or doesn't fit)", async () => {
    setup(offers, { ok: true }, false);
    fireEvent.click(screen.getByRole("button", { name: "Find a stronger word" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use “enormous”" }));
    expect(await screen.findByText(/can’t go on the page right now/)).toBeTruthy();
  });

  it("a double tap on Use logs and swaps once", async () => {
    const { accept, onUse } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Find a stronger word" }));
    const use = await screen.findByRole("button", { name: "Use “enormous”" });
    fireEvent.click(use);
    fireEvent.click(use);
    await screen.findByText("You changed it to “enormous”.");
    expect(accept).toHaveBeenCalledTimes(1);
    expect(onUse).toHaveBeenCalledTimes(1);
  });

  it("shows our own line, labelled, when there is no suggestion, and friendly words for needs-words and refusals", async () => {
    setup({ ok: true, kind: "none", text: "No word ideas this time. Your own words are ready to use!", label });
    fireEvent.click(screen.getByRole("button", { name: "Check my spelling" }));
    expect(await screen.findByText(/No word ideas this time/)).toBeTruthy();
    cleanup();
    setup({ ok: false, reason: "needs_words" });
    fireEvent.click(screen.getByRole("button", { name: "Check my spelling" }));
    expect(await screen.findByText(/Write a few words on your page first/)).toBeTruthy();
    cleanup();
    setup({ ok: false, reason: "unavailable" });
    fireEvent.click(screen.getByRole("button", { name: "Check my spelling" }));
    expect(await screen.findByText(/isn’t available right now/)).toBeTruthy();
  });

  it("the sentence read aloud names the child's word and the offer, per kind", () => {
    expect(offerSentence("spelling", { from: "nite", to: "night" })).toBe("Storybooks usually spell nite like this: night.");
    expect(offerSentence("stronger", { from: "big", to: "enormous" })).toBe("Instead of big, you could try enormous.");
  });
});
