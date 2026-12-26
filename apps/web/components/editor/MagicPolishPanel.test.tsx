// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PagePictureView } from "@/components/ai/types";
import type { AiVersionActionResult } from "@/lib/aiVersions/actions";
import type { MagicPolishActionResult } from "@/lib/magicPolish/actions";
import { MagicPolishPanel, magicPolishMaxPolls, magicPolishPollMs, type MagicPolishActions } from "./MagicPolishPanel";

// SS-84: the Magic Polish entry and picker in the page editor. The picker
// opens on "Keep my drawing" every time and never pre-selects an AI version;
// the original is never changed; the child can go back to it at any time;
// every AI version is labelled; a failure never says why. Synthetic versions
// and URLs only.

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => refresh() }) }));
const flushPendingSaves = vi.fn();
vi.mock("@/lib/editor/pendingSaves", () => ({ flushPendingSaves: () => flushPendingSaves() }));

const label = { text: "AI helper", kidText: "A computer helped with this." };
const noVersions: PagePictureView = { pageId: "page-1", originalImageUrl: "/media/original-token", versions: [], shownVersionId: null };
const withVersions = (shownVersionId: string | null = null): PagePictureView => ({
  pageId: "page-1",
  originalImageUrl: "/media/original-token",
  shownVersionId,
  versions: [
    { id: "v1", name: "Version 1", imageUrl: "/media/v1-token", feature: "magic_polish", inBook: shownVersionId === "v1", label },
    { id: "v2", name: "Version 2", imageUrl: "/media/v2-token", feature: "magic_polish", inBook: shownVersionId === "v2", label },
  ],
});

let actions: { request: ReturnType<typeof vi.fn>; status: ReturnType<typeof vi.fn>; choose: ReturnType<typeof vi.fn>; keepOriginal: ReturnType<typeof vi.fn> };
const onPictureChange = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockReset();
  onPictureChange.mockReset();
  flushPendingSaves.mockReset().mockResolvedValue(true);
  actions = { request: vi.fn(), status: vi.fn(), choose: vi.fn(), keepOriginal: vi.fn() };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderPanel(picture: PagePictureView, latest: { status: "queued" | "running" | "done" | "failed"; versionsSaved: number } | null = null, drawingSaves = 0) {
  return render(panel(picture, latest, drawingSaves));
}

function panel(picture: PagePictureView, latest: { status: "queued" | "running" | "done" | "failed"; versionsSaved: number } | null = null, drawingSaves = 0) {
  return (
    <MagicPolishPanel
      pageId="page-1"
      label={label}
      picture={picture}
      madeBy="Kid A"
      latest={latest}
      drawingSaves={drawingSaves}
      actions={actions as unknown as MagicPolishActions}
      onPictureChange={onPictureChange}
    />
  );
}

const ok = (status: "queued" | "running" | "done" | "failed", versionsSaved = 0): MagicPolishActionResult => ({ ok: true, request: { status, versionsSaved } });
const tick = async (ms = magicPolishPollMs) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

describe("MagicPolishPanel", () => {
  it("shows the entry with its AI label, and sends only the page after saving the drawing", async () => {
    actions.request.mockResolvedValue(ok("queued"));
    renderPanel(noVersions);
    expect(screen.getByRole("heading", { name: "Magic Polish" })).toBeTruthy();
    expect(within(screen.getByTestId("magic-polish")).getAllByText("AI helper").length).toBeGreaterThan(0);
    // No prompt or text box anywhere.
    expect(screen.queryByRole("textbox")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try Magic Polish" }));
    });
    expect(flushPendingSaves).toHaveBeenCalled();
    expect(actions.request).toHaveBeenCalledWith({ pageId: "page-1", style: "close" });
    expect(screen.getByTestId("magic-polish-working")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Try Magic Polish" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("polls while queued or running, then reloads the view and opens the picker on the original", async () => {
    actions.status.mockResolvedValueOnce(ok("running")).mockResolvedValueOnce(ok("done", 2));
    const view = renderPanel(noVersions, { status: "queued", versionsSaved: 0 });
    expect(screen.getByTestId("magic-polish-working")).toBeTruthy();
    await tick();
    expect(actions.status).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    await tick();
    expect(actions.status).toHaveBeenCalledTimes(2);
    expect(actions.status).toHaveBeenCalledWith({ pageId: "page-1" });
    expect(refresh).toHaveBeenCalledTimes(1);
    // The refreshed view brings the versions that passed moderation.
    view.rerender(
      <MagicPolishPanel pageId="page-1" label={label} picture={withVersions()} madeBy="Kid A" latest={null} actions={actions as unknown as MagicPolishActions} onPictureChange={onPictureChange} />,
    );
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios).toHaveLength(3);
    expect(radios.map((r) => r.checked)).toEqual([true, false, false]);
    expect(screen.getByRole("radio", { name: /Keep my drawing/ })).toHaveProperty("checked", true);
    // No more polling once done.
    await tick(magicPolishPollMs * 3);
    expect(actions.status).toHaveBeenCalledTimes(2);
  });

  it("a failure shows one friendly message and never the reason", async () => {
    actions.status.mockResolvedValue(ok("failed"));
    renderPanel(noVersions, { status: "running", versionsSaved: 0 });
    await tick();
    const message = screen.getByTestId("magic-polish-unavailable").textContent ?? "";
    expect(message).toContain("isn’t working right now");
    expect(message).toContain("Your drawing is safe");
    expect(message).not.toMatch(/moderat|level|flag|consent|error|blocked/i);
    expect(refresh).not.toHaveBeenCalled();

    cleanup();
    actions.request.mockResolvedValue({ ok: false, reason: "failed" });
    renderPanel(noVersions);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try Magic Polish" }));
    });
    expect(screen.getByTestId("magic-polish-unavailable")).toBeTruthy();

    cleanup();
    // An unsaved drawing isn't polished from an older one.
    flushPendingSaves.mockResolvedValue(false);
    actions.request.mockClear();
    renderPanel(noVersions);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try Magic Polish" }));
    });
    expect(actions.request).not.toHaveBeenCalled();
    expect(screen.getByTestId("magic-polish-unavailable")).toBeTruthy();
  });

  it("stops waiting after a while and says so, kindly", async () => {
    actions.status.mockResolvedValue(ok("running"));
    renderPanel(noVersions, { status: "running", versionsSaved: 0 });
    await tick(magicPolishPollMs * (magicPolishMaxPolls + 1));
    expect(actions.status).toHaveBeenCalledTimes(magicPolishMaxPolls);
    expect(screen.getByTestId("magic-polish-unavailable")).toBeTruthy();
  });

  it("a done request with no version that passed says so without a reason", async () => {
    actions.status.mockResolvedValue(ok("done", 0));
    renderPanel(noVersions, { status: "running", versionsSaved: 0 });
    await tick();
    expect(screen.getByText(/No magic versions this time/)).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("puts a chosen version in the book, and the child can switch back to the original at any time", async () => {
    const chosen: AiVersionActionResult = { ok: true, picture: withVersions("v2") };
    const kept: AiVersionActionResult = { ok: true, picture: withVersions(null) };
    actions.choose.mockResolvedValue(chosen);
    actions.keepOriginal.mockResolvedValue(kept);
    renderPanel(withVersions());
    fireEvent.click(screen.getByRole("button", { name: "Choose a picture" }));
    fireEvent.click(screen.getByRole("radio", { name: /Version 2/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Put this one in my book" }));
    });
    expect(actions.choose).toHaveBeenCalledWith({ pageId: "page-1", versionId: "v2" });
    expect(onPictureChange).toHaveBeenLastCalledWith(withVersions("v2"));

    // Opening the picker again starts on the original, even with a version in the book.
    fireEvent.click(screen.getByRole("button", { name: "Choose a picture" }));
    expect(screen.getByRole("radio", { name: /Keep my drawing/ })).toHaveProperty("checked", true);
    expect(screen.getByRole("radio", { name: /Version 2/ })).toHaveProperty("checked", false);
    expect(screen.getByText("In your book now")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Use my drawing" }));
    });
    expect(actions.keepOriginal).toHaveBeenCalledWith({ pageId: "page-1" });
    expect(onPictureChange).toHaveBeenLastCalledWith(withVersions(null));
    expect(screen.getByText("Your drawing is in your book.")).toBeTruthy();
  });

  it("labels every AI version and keeps the original framed as the child's own", () => {
    renderPanel(withVersions());
    fireEvent.click(screen.getByRole("button", { name: "Choose a picture" }));
    for (const choice of screen.getAllByTestId("choice-ai")) expect(within(choice).getByText("AI helper")).toBeTruthy();
    const original = screen.getByTestId("choice-original");
    expect(within(original).getByText("Made by Kid A")).toBeTruthy();
    expect(within(original).getByText("Always kept")).toBeTruthy();
    expect(within(original).queryByText("AI helper")).toBeNull();
  });

  it("a page with no drawing yet waits for the first drawing save, without a reload (Codex, PR #114)", async () => {
    actions.request.mockResolvedValue(ok("queued"));
    const empty: PagePictureView = { ...noVersions, originalImageUrl: null };
    const view = renderPanel(empty);
    expect(screen.getByText(/Draw a picture first/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Try Magic Polish" }) as HTMLButtonElement).disabled).toBe(true);
    view.rerender(panel(empty, null, 1));
    expect(screen.queryByText(/Draw a picture first/)).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try Magic Polish" }));
    });
    expect(actions.request).toHaveBeenCalledWith({ pageId: "page-1", style: "close" });
  });

  it("saves a pending drawing before choosing, and stops if it doesn't land (Codex, PR #114)", async () => {
    const order: string[] = [];
    flushPendingSaves.mockImplementation(async () => {
      order.push("flush");
      return true;
    });
    actions.choose.mockImplementation(async () => {
      order.push("choose");
      return { ok: true, picture: withVersions("v1") };
    });
    renderPanel(withVersions());
    fireEvent.click(screen.getByRole("button", { name: "Choose a picture" }));
    fireEvent.click(screen.getByRole("radio", { name: /Version 1/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Put this one in my book" }));
    });
    expect(order).toEqual(["flush", "choose"]);

    cleanup();
    flushPendingSaves.mockResolvedValue(false);
    actions.choose.mockClear();
    onPictureChange.mockClear();
    renderPanel(withVersions());
    fireEvent.click(screen.getByRole("button", { name: "Choose a picture" }));
    fireEvent.click(screen.getByRole("radio", { name: /Version 1/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Put this one in my book" }));
    });
    expect(actions.choose).not.toHaveBeenCalled();
    expect(onPictureChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("magic-polish-unavailable")).toBeTruthy();
  });

  it("versions of an older drawing aren't offered once the drawing changed; a refused choice reloads the view (Codex, PR #114)", async () => {
    // The same picture from the server, then a drawing save lands.
    const loaded = withVersions();
    const view = renderPanel(loaded);
    expect(screen.getByRole("button", { name: "Choose a picture" })).toBeTruthy();
    view.rerender(panel(loaded, null, 1));
    expect(screen.queryByRole("button", { name: "Choose a picture" })).toBeNull();
    expect(screen.getByRole("button", { name: "Try Magic Polish" })).toBeTruthy();
    // Fresh versions from the server are offered again.
    view.rerender(panel({ ...withVersions(), versions: [{ id: "v3", name: "Version 1", imageUrl: "/media/v3-token", feature: "magic_polish", inBook: false, label }] }, null, 1));
    fireEvent.click(screen.getByRole("button", { name: "Choose a picture" }));
    // The server refuses a version that no longer matches the original.
    actions.choose.mockResolvedValue({ ok: false, reason: "failed" });
    fireEvent.click(screen.getByRole("radio", { name: /Version 1/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Put this one in my book" }));
    });
    expect(refresh).toHaveBeenCalled();
    expect(onPictureChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("magic-polish-unavailable")).toBeTruthy();
  });

  it("uses kid-sized targets for its own buttons", () => {
    renderPanel(withVersions());
    for (const name of ["Choose a picture", "Try new versions"]) expect(screen.getByRole("button", { name }).className).toContain("min-h-14");
  });
});

// SS-85: the style slider, from "My drawing" to "Storybook". It starts at the
// "My drawing" end every time the panel opens, sends its step with the
// request, and asking again at another step never touches the original.
describe("MagicPolishPanel style slider", () => {
  const slider = () => screen.getByRole("slider", { name: "How much magic?" }) as HTMLInputElement;
  const steps = () => Array.from(screen.getByTestId("magic-polish-style").querySelectorAll<HTMLButtonElement>("button[data-style]"));

  it("starts at the 'My drawing' end, with a visible name and icon for each of its three steps", () => {
    renderPanel(noVersions);
    expect(slider().value).toBe("0");
    expect(slider().min).toBe("0");
    expect(slider().max).toBe("2");
    expect(slider().getAttribute("aria-valuetext")).toMatch(/^My drawing: /);
    expect(steps().map((b) => b.textContent)).toEqual(["My drawing", "A bit of magic", "Storybook"]);
    expect(steps().map((b) => b.dataset.style)).toEqual(["close", "balanced", "storybook"]);
    for (const step of steps()) {
      expect(step.querySelector("svg")).not.toBeNull();
      // Kid-sized: at least 48 px each way.
      expect(step.className).toContain("min-h-12");
      expect(step.className).toContain("min-w-12");
    }
    expect(slider().className).toContain("h-12");
    expect(steps()[0]?.dataset.on).toBe("true");
  });

  it("sends the step it is on: the keyboard or a drag moves the input, a tap on a step's name moves it too", async () => {
    actions.request.mockResolvedValue(ok("queued"));
    renderPanel(noVersions);
    fireEvent.change(slider(), { target: { value: "2" } });
    expect(slider().getAttribute("aria-valuetext")).toMatch(/^Storybook: /);
    expect(screen.getByTestId("magic-polish-style-hint").textContent).toContain("storybook");
    fireEvent.click(steps()[1] as HTMLButtonElement);
    expect(slider().value).toBe("1");
    expect(slider().getAttribute("aria-valuetext")).toMatch(/^A bit of magic: /);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try Magic Polish" }));
    });
    expect(actions.request).toHaveBeenCalledWith({ pageId: "page-1", style: "balanced" });
    // Locked while the versions are being made.
    expect(slider().disabled).toBe(true);
  });

  it("starts at 'My drawing' again every time the panel opens", () => {
    const first = renderPanel(noVersions);
    fireEvent.change(slider(), { target: { value: "2" } });
    expect(slider().value).toBe("2");
    first.unmount();
    renderPanel(noVersions);
    expect(slider().value).toBe("0");
    expect(slider().getAttribute("aria-valuetext")).toMatch(/^My drawing: /);
  });

  it("asking again at a new step keeps the original untouched, and the picker still opens on 'Keep my drawing'", async () => {
    actions.request.mockResolvedValue(ok("done", 2));
    const loaded = withVersions();
    const view = renderPanel(loaded);
    fireEvent.change(slider(), { target: { value: "2" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Try new versions" }));
    });
    expect(actions.request).toHaveBeenCalledTimes(1);
    expect(actions.request).toHaveBeenCalledWith({ pageId: "page-1", style: "storybook" });
    // Asking changes nothing in the book and chooses nothing.
    expect(actions.choose).not.toHaveBeenCalled();
    expect(actions.keepOriginal).not.toHaveBeenCalled();
    expect(onPictureChange).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
    // The reloaded view keeps the same original beside the new versions.
    const fresh: PagePictureView = {
      ...loaded,
      versions: [...loaded.versions, { id: "v3", name: "Version 3", imageUrl: "/media/v3-token", feature: "magic_polish", inBook: false, label }],
    };
    view.rerender(panel(fresh));
    expect(fresh.originalImageUrl).toBe(loaded.originalImageUrl);
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios).toHaveLength(4);
    expect(radios.map((r) => r.checked)).toEqual([true, false, false, false]);
    expect(screen.getByRole("radio", { name: /Keep my drawing/ })).toHaveProperty("checked", true);
    // The slider is out of the way while picking.
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("isn't offered before there is a drawing", () => {
    renderPanel({ ...noVersions, originalImageUrl: null });
    expect(screen.queryByRole("slider")).toBeNull();
  });
});
