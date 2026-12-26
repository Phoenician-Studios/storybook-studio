// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PagePictureView } from "@/components/ai/types";
import { PagePicturePanel, type PagePictureActions } from "./PagePicturePanel";
import { pictureRequestPollMs } from "./useAiPictureRequest";

// SS-237: pictures from the page's words. One tap and no prompt; the picker
// opens on what the author has and never pre-selects an AI picture; every one
// is labelled; only what the author can put right is explained. What it shares
// with Magic Polish is tested in MagicPolishPanel.test.tsx. Synthetic data only.

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => refresh() }) }));
const flushPendingSaves = vi.fn();
vi.mock("@/lib/editor/pendingSaves", () => ({ flushPendingSaves: () => flushPendingSaves() }));

const label = { text: "AI helper", kidText: "A computer made this picture." };
const version = (id: string, name: string, feature: "magic_polish" | "page_picture") => ({ id, name, feature, imageUrl: `/media/${id}`, inBook: false, label });
const view = (originalImageUrl: string | null, versions: PagePictureView["versions"] = [], shownVersionId: string | null = null): PagePictureView => ({ pageId: "page-1", originalImageUrl, versions, shownVersionId });
const two = [version("w1", "Version 1", "page_picture"), version("w2", "Version 2", "page_picture")];

const actions = { request: vi.fn(), status: vi.fn(), choose: vi.fn(), keepOriginal: vi.fn() };
const onPictureChange = vi.fn();
const panel = (picture: PagePictureView, latest: Parameters<typeof PagePicturePanel>[0]["latest"] = null, drawingSaves = 0) => (
  <PagePicturePanel pageId="page-1" label={label} picture={picture} madeBy="Kid A" latest={latest} drawingSaves={drawingSaves} actions={actions as unknown as PagePictureActions} onPictureChange={onPictureChange} />
);
const click = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));

beforeEach(() => {
  vi.useFakeTimers();
  for (const fn of [refresh, onPictureChange, ...Object.values(actions)]) fn.mockReset();
  flushPendingSaves.mockReset().mockResolvedValue(true);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("PagePicturePanel", () => {
  it("saves the page first, then asks with the page only: no prompt, no text box", async () => {
    actions.request.mockResolvedValue({ ok: true, request: { status: "queued", versionsSaved: 0 } });
    render(panel(view(null)));
    expect(screen.queryByRole("textbox")).toBeNull();
    await click("Make a picture");
    expect(flushPendingSaves).toHaveBeenCalled();
    expect(actions.request).toHaveBeenCalledWith({ pageId: "page-1" });
    expect(screen.getByTestId("page-pictures-working")).toBeTruthy();
  });

  it("doesn't ask while the words can't be saved", async () => {
    flushPendingSaves.mockResolvedValue(false);
    render(panel(view(null)));
    await click("Make a picture");
    expect(actions.request).not.toHaveBeenCalled();
    expect(screen.getByTestId("page-pictures-unavailable")).toBeTruthy();
  });

  it("waits for the pictures, then opens the picker on no picture, with none pre-selected", async () => {
    actions.status.mockResolvedValue({ ok: true, request: { status: "done", versionsSaved: 2 } });
    const { rerender } = render(panel(view(null), { status: "running", versionsSaved: 0 }));
    await act(async () => void (await vi.advanceTimersByTimeAsync(pictureRequestPollMs)));
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender(panel(view(null, two)));
    expect((screen.getAllByRole("radio") as HTMLInputElement[]).map((r) => r.checked)).toEqual([true, false, false]);
    expect(screen.getByRole("radio", { name: /No picture for now/ })).toBeTruthy();
    expect(screen.getAllByText("AI helper")).toHaveLength(3); // The panel and each picture.
  });

  it("lists only pictures made from the words, next to the author's own drawing when there is one", async () => {
    render(panel(view("/media/drawing", [version("m1", "Version 1", "magic_polish"), ...two])));
    await click("Choose a picture");
    expect(screen.getAllByTestId("choice-ai")).toHaveLength(2);
    expect((screen.getByRole("radio", { name: /Keep my drawing/ }) as HTMLInputElement).checked).toBe(true);
  });

  it("puts the chosen one in the book, and says the drawing is kept", async () => {
    const after = view("/media/drawing", two, "w2");
    actions.choose.mockResolvedValue({ ok: true, picture: after });
    render(panel(view("/media/drawing", two)));
    await click("Choose a picture");
    fireEvent.click(screen.getByRole("radio", { name: /Version 2/ }));
    await click("Put this one in my book");
    expect(actions.choose).toHaveBeenCalledWith({ pageId: "page-1", versionId: "w2" });
    expect(onPictureChange).toHaveBeenCalledWith(after);
    expect(screen.getByText(/Your drawing is always kept/)).toBeTruthy();
  });

  it("stops offering them once the author draws on the page", () => {
    const { rerender } = render(panel(view(null, two)));
    expect(screen.getByRole("button", { name: "Choose a picture" })).toBeTruthy();
    const same = view(null, two);
    rerender(panel(same));
    rerender(panel(same, null, 1));
    expect(screen.queryByRole("button", { name: "Choose a picture" })).toBeNull();
  });

  it("explains what the author can put right, and nothing else", async () => {
    render(panel(view(null)));
    actions.request.mockResolvedValueOnce({ ok: false, reason: "no_words" });
    await click("Make a picture");
    expect(screen.getByTestId("page-pictures-refused").textContent).toContain("Write some words on this page first");
    actions.request.mockResolvedValueOnce({ ok: false, reason: "words_only" });
    await click("Make a picture");
    expect(screen.getByTestId("page-pictures-refused").textContent).toContain("layout with a picture");
    actions.request.mockResolvedValueOnce({ ok: false, reason: "failed" });
    await click("Make a picture");
    expect(screen.queryByTestId("page-pictures-refused")).toBeNull();
    expect(screen.getByTestId("page-pictures-unavailable").textContent).not.toMatch(/moderat|level|flag|consent|error|blocked/i);
  });
});
