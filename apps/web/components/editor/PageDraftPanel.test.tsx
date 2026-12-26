// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flushPendingSaves = vi.fn();
vi.mock("@/lib/editor/pendingSaves", () => ({ flushPendingSaves: () => flushPendingSaves() }));

const { PageDraftPanel } = await import("./PageDraftPanel");

// Parent-mode page drafts (SS-235). Synthetic data only.
const label = { text: "AI helper", kidText: "A computer helped with this." };
const draft = "Olo shut one eye.\nThen he shut the other.";
const ok = { ok: true, draft, label } as const;

function show(ask = vi.fn().mockResolvedValue(ok), onAdd = vi.fn().mockReturnValue(true), hasWords = false) {
  const onReplace = vi.fn().mockReturnValue(true);
  render(<PageDraftPanel pageId="page-1" label={label} ask={ask} hasWords={hasWords} onAdd={onAdd} onReplace={onReplace} />);
  return { ask, onAdd, onReplace };
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const box = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Draft for this page" });

beforeEach(() => {
  flushPendingSaves.mockReset();
  flushPendingSaves.mockResolvedValue(true);
});
afterEach(() => cleanup());

describe("PageDraftPanel (SS-235)", () => {
  it("offers one page's draft, labelled, and asks for nothing by itself", () => {
    const { ask } = show();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Get a draft"]);
    expect(screen.getAllByTestId("ai-helper-label")).toHaveLength(1);
    expect(ask).not.toHaveBeenCalled();
  });

  it("saves the page first, then shows a labelled draft that is not on the page yet", async () => {
    const { ask, onAdd } = show();
    click("Get a draft");
    expect((await box()).value).toBe(draft);
    expect(flushPendingSaves.mock.invocationCallOrder[0]).toBeLessThan(ask.mock.invocationCallOrder[0] ?? 0);
    expect(ask).toHaveBeenCalledWith({ pageId: "page-1" });
    expect(screen.getAllByTestId("ai-helper-label")).toHaveLength(2);
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("adds the parent's version of the draft only on their tap", async () => {
    const { onAdd } = show();
    click("Get a draft");
    fireEvent.change(await box(), { target: { value: " Olo shut both eyes. " } });
    click("Add to my page");
    expect(onAdd).toHaveBeenCalledExactlyOnceWith("Olo shut both eyes.");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText(/Added to your page/)).toBeTruthy();
  });

  it("on a page with words, a new version takes their place only on the parent's tap (SS-238)", async () => {
    const { ask, onAdd, onReplace } = show(undefined, undefined, true);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Carry on from my words", "Write this page a new way"]);
    click("Write this page a new way");
    const area = await screen.findByRole("textbox", { name: "New version of this page" });
    expect(ask).toHaveBeenCalledWith({ pageId: "page-1", rewrite: true });
    expect(onReplace).not.toHaveBeenCalled();
    fireEvent.change(area, { target: { value: "Olo hooted." } });
    click("Use this instead");
    expect(onReplace).toHaveBeenCalledExactlyOnceWith("Olo hooted.");
    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByText(/earlier versions/)).toBeTruthy();
  });

  it("skips without touching the page", async () => {
    const { onAdd } = show();
    click("Get a draft");
    await box();
    click("Skip this draft");
    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByText("Skipped. Nothing on your page changed.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Get another draft" })).toBeTruthy();
  });

  it("keeps the draft when the page has no room for it", async () => {
    show(undefined, vi.fn().mockReturnValue(false));
    click("Get a draft");
    await box();
    click("Add to my page");
    expect(screen.getByText(/didn’t fit on this page/)).toBeTruthy();
    expect((await box()).value).toBe(draft);
  });

  it.each([
    ["unavailable", /aren’t available right now/],
    ["needs_plan", /at least three cards/],
    ["personal_details", /personal details/],
    ["safety_wording", /on our safety list/],
    ["no_draft", /No draft came back/],
  ] as const)("shows a plain message for %s", async (reason, text) => {
    show(vi.fn().mockResolvedValue({ ok: false, reason }));
    click("Get a draft");
    await waitFor(() => expect(screen.getByText(text)).toBeTruthy());
  });

  it("doesn't ask when the page's words couldn't be saved", async () => {
    flushPendingSaves.mockResolvedValue(false);
    const { ask } = show();
    click("Get a draft");
    await waitFor(() => expect(screen.getByText(/aren’t available right now/)).toBeTruthy());
    expect(ask).not.toHaveBeenCalled();
  });
});
