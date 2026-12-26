// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flushPendingSaves = vi.fn();
const releaseWords = vi.fn();
const lockPageWords = vi.fn(() => releaseWords);
vi.mock("@/lib/editor/pendingSaves", () => ({ flushPendingSaves: () => flushPendingSaves(), lockPageWords: () => lockPageWords() }));

const { PageDraftPanel } = await import("./PageDraftPanel");

// Page drafts (SS-235, SS-240). Synthetic data only.
const label = { text: "AI helper", kidText: "A computer helped with this." };
const draft = "Olo shut one eye.\nThen he shut the other.";
const ok = { ok: true, draft, label } as const;

function show(ask = vi.fn().mockResolvedValue(ok), onAdd = vi.fn().mockReturnValue(true), hasWords = false, keep = vi.fn().mockResolvedValue({ ok: true }), fits = vi.fn().mockReturnValue(true)) {
  const onReplace = vi.fn().mockReturnValue(true);
  render(<PageDraftPanel pageId="page-1" label={label} ask={ask} keep={keep} hasWords={hasWords} fits={fits} onAdd={onAdd} onReplace={onReplace} />);
  return { ask, keep, onAdd, onReplace };
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const box = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Draft for this page" });

beforeEach(() => {
  flushPendingSaves.mockReset();
  flushPendingSaves.mockResolvedValue(true);
  releaseWords.mockClear();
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

  it("adds the author's version of the draft only on their tap, once the server knows (SS-240)", async () => {
    const { keep, onAdd } = show();
    click("Get a draft");
    fireEvent.change(await box(), { target: { value: " Olo shut both eyes. " } });
    click("Add to my page");
    await waitFor(() => expect(onAdd).toHaveBeenCalledExactlyOnceWith("Olo shut both eyes."));
    expect(keep).toHaveBeenCalledExactlyOnceWith({ pageId: "page-1", rewrite: false });
    expect(keep.mock.invocationCallOrder[0]).toBeLessThan(onAdd.mock.invocationCallOrder[0] ?? 0);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText(/Added to your page/)).toBeTruthy();
  });

  it("on a page with words, a new version takes their place only on the author's tap (SS-238)", async () => {
    const { ask, keep, onAdd, onReplace } = show(undefined, undefined, true);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Carry on from my words", "Write this page a new way"]);
    click("Write this page a new way");
    const area = await screen.findByRole("textbox", { name: "New version of this page" });
    expect(ask).toHaveBeenCalledWith({ pageId: "page-1", rewrite: true });
    expect(onReplace).not.toHaveBeenCalled();
    fireEvent.change(area, { target: { value: "Olo hooted." } });
    click("Use this instead");
    await waitFor(() => expect(onReplace).toHaveBeenCalledExactlyOnceWith("Olo hooted."));
    // The old words go into the page's history first, with nothing typed in between.
    expect(keep).toHaveBeenCalledExactlyOnceWith({ pageId: "page-1", rewrite: true });
    expect(keep.mock.invocationCallOrder[0]).toBeLessThan(onReplace.mock.invocationCallOrder[0] ?? 0);
    expect(releaseWords).toHaveBeenCalledTimes(1);
    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByText(/earlier versions/)).toBeTruthy();
  });

  it("replaces nothing when the old words couldn't be kept, and keeps the draft (SS-238)", async () => {
    const { onReplace } = show(undefined, undefined, true, vi.fn().mockResolvedValue({ ok: false }));
    click("Write this page a new way");
    await screen.findByRole("textbox", { name: "New version of this page" });
    click("Use this instead");
    expect(await screen.findByText(/nothing was replaced/)).toBeTruthy();
    expect(onReplace).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe(draft);
  });

  it("adds nothing when the server couldn't note it (SS-240)", async () => {
    const { onAdd } = show(undefined, undefined, false, vi.fn().mockRejectedValue(new Error("offline")));
    click("Get a draft");
    await box();
    click("Add to my page");
    expect(await screen.findByText(/nothing was added/)).toBeTruthy();
    expect(onAdd).not.toHaveBeenCalled();
    expect((await box()).value).toBe(draft);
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

  it("keeps the draft when the page has no room for it, and never tells the server it was kept (SS-240)", async () => {
    const { keep, onAdd } = show(undefined, undefined, false, undefined, vi.fn().mockReturnValue(false));
    click("Get a draft");
    await box();
    click("Add to my page");
    expect(await screen.findByText(/didn’t fit on this page/)).toBeTruthy();
    expect(keep).not.toHaveBeenCalled();
    expect(onAdd).not.toHaveBeenCalled();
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
