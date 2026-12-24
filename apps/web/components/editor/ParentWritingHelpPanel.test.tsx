// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flushPendingSaves = vi.fn();
vi.mock("@/lib/editor/pendingSaves", () => ({ flushPendingSaves: () => flushPendingSaves() }));

const { ParentWritingHelpPanel } = await import("./ParentWritingHelpPanel");

// Parent-mode writing help (SS-80). Synthetic data only.
const label = { text: "AI helper", kidText: "A computer helped with this." };

beforeEach(() => {
  flushPendingSaves.mockReset();
  flushPendingSaves.mockResolvedValue(true);
});
afterEach(() => cleanup());

describe("ParentWritingHelpPanel (SS-80)", () => {
  it("offers structure, rhyme and editing help on this page only, with no 'write my book' action", () => {
    const ask = vi.fn();
    render(<ParentWritingHelpPanel pageId="page-1" label={label} ask={ask} />);
    expect(screen.getByRole("heading", { name: "Writing help" })).toBeTruthy();
    for (const name of ["Structure", "Rhyme", "Editing"]) expect(screen.getByRole("radio", { name: new RegExp(name) })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Get ideas for this page" })).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByText(/Nothing on the page changes unless you edit it yourself/)).toBeTruthy();
    expect(screen.getAllByTestId("ai-helper-label")).toHaveLength(1);
    expect(ask).not.toHaveBeenCalled();
  });

  it("saves the page first, asks for the chosen kind, and shows labelled suggestions without applying them", async () => {
    const ask = vi.fn().mockResolvedValue({ ok: true, suggestions: ["Try ending on the moon line.", "'Round' rhymes with 'sound'."], note: null, label });
    render(<ParentWritingHelpPanel pageId="page-1" label={label} ask={ask} />);
    fireEvent.click(screen.getByRole("radio", { name: /Rhyme/ }));
    fireEvent.click(screen.getByRole("button", { name: "Get ideas for this page" }));
    await waitFor(() => expect(screen.getByTestId("writing-help-suggestions")).toBeTruthy());
    expect(flushPendingSaves.mock.invocationCallOrder[0]).toBeLessThan(ask.mock.invocationCallOrder[0] ?? 0);
    expect(ask).toHaveBeenCalledWith({ pageId: "page-1", kind: "rhyme" });
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Try ending on the moon line.", "'Round' rhymes with 'sound'."]);
    expect(screen.getAllByTestId("ai-helper-label")).toHaveLength(2);
    expect(screen.getByText("Suggestions only. Your words stay as you wrote them.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /use this|apply|insert|replace/i })).toBeNull();
    expect(screen.getByRole("button", { name: "Get more ideas" })).toBeTruthy();
  });

  it("sends a passage copied from the page when one is given", async () => {
    const ask = vi.fn().mockResolvedValue({ ok: true, suggestions: ["Shorter."], note: null, label });
    render(<ParentWritingHelpPanel pageId="page-1" label={label} ask={ask} />);
    fireEvent.click(screen.getByRole("radio", { name: /Editing/ }));
    fireEvent.change(screen.getByRole("textbox", { name: /Only part of this page/ }), { target: { value: "  The moon was round.  " } });
    fireEvent.click(screen.getByRole("button", { name: "Get ideas for this page" }));
    await waitFor(() => expect(ask).toHaveBeenCalledWith({ pageId: "page-1", kind: "editing", passage: "The moon was round." }));
  });

  it("shows our fixed line when there were no suggestions", async () => {
    const ask = vi.fn().mockResolvedValue({ ok: true, suggestions: [], note: "No suggestions this time. Your own words are unchanged.", label });
    render(<ParentWritingHelpPanel pageId="page-1" label={label} ask={ask} />);
    fireEvent.click(screen.getByRole("button", { name: "Get ideas for this page" }));
    await waitFor(() => expect(screen.getByText("No suggestions this time. Your own words are unchanged.")).toBeTruthy());
  });

  it.each([
    ["unavailable", /isn’t available right now/],
    ["not_on_page", /isn’t on this page/],
    ["personal_details", /personal details/],
    ["safety_wording", /on our safety list/],
    ["needs_words", /Write a few words on this page first/],
  ] as const)("shows a plain message for %s", async (reason, text) => {
    const ask = vi.fn().mockResolvedValue({ ok: false, reason });
    render(<ParentWritingHelpPanel pageId="page-1" label={label} ask={ask} />);
    fireEvent.click(screen.getByRole("button", { name: "Get ideas for this page" }));
    await waitFor(() => expect(screen.getByText(text)).toBeTruthy());
  });

  it("doesn't ask when the page's words couldn't be saved", async () => {
    flushPendingSaves.mockResolvedValue(false);
    const ask = vi.fn();
    render(<ParentWritingHelpPanel pageId="page-1" label={label} ask={ask} />);
    fireEvent.click(screen.getByRole("button", { name: "Get ideas for this page" }));
    await waitFor(() => expect(screen.getByText(/isn’t available right now/)).toBeTruthy());
    expect(ask).not.toHaveBeenCalled();
  });
});
