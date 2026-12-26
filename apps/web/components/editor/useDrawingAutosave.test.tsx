// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addItem } from "@/lib/drawing/edit";
import { emptyDrawing, type Drawing } from "@/lib/drawing/types";
import type { LayoutId } from "@storybook-studio/book-layout";
import { flushPendingSaves, holdDrawingSaves } from "@/lib/editor/pendingSaves";
import { DRAWING_SAVE_DELAY_MS, useDrawingAutosave } from "./useDrawingAutosave";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const layerId = emptyDrawing.layers[0]!.id;
const withSun = (d: Drawing, id: string) => addItem(d, layerId, { kind: "sticker", id, sticker: "sun", x: 1, y: 1, size: 1 });
const render = vi.fn(async (d: Drawing) => new Blob([JSON.stringify(d)], { type: "image/png" }));

const picture = { synthetic: "saved picture" } as unknown as CanvasImageSource;
const loadBase = vi.fn(async () => picture);

function setup(save: (png: Blob) => Promise<boolean>, initial: Drawing = emptyDrawing, baseUrl?: string, load = loadBase) {
  return renderHook(({ drawing, layout }) => useDrawingAutosave({ drawing, trim: "hardcover_8_5x8_5", layout, save, baseUrl, render, loadBase: load }), {
    initialProps: { drawing: initial, layout: "picture_top" as LayoutId },
  });
}

describe("useDrawingAutosave", () => {
  it("saves the newest drawing once drawing pauses, not the one it opened with", async () => {
    const save = vi.fn(async () => true);
    const hook = setup(save);
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).not.toHaveBeenCalled();
    const one = withSun(emptyDrawing, "a");
    const two = withSun(one, "b");
    hook.rerender({ layout: "picture_top", drawing: one });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS / 2));
    hook.rerender({ layout: "picture_top", drawing: two });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenLastCalledWith(two, "hardcover_8_5x8_5", "picture_top", undefined);
  });

  it("doesn't send the same drawing again when only the save callback is new, after a save that failed (SS-244)", async () => {
    const save = vi.fn(async () => false);
    const drawing = withSun(emptyDrawing, "a");
    const hook = renderHook(
      ({ drawing: d }) => useDrawingAutosave({ drawing: d, trim: "hardcover_8_5x8_5", layout: "picture_top", save: () => save(), render, loadBase }),
      { initialProps: { drawing: emptyDrawing } },
    );
    hook.rerender({ drawing });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).toHaveBeenCalledTimes(1);
    hook.rerender({ drawing });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS * 3));
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("saves an undo back to the drawing it opened with, once it was changed", async () => {
    const save = vi.fn(async () => true);
    const opened = withSun(emptyDrawing, "a");
    const hook = setup(save, opened);
    hook.rerender({ layout: "picture_top", drawing: withSun(opened, "b") });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    hook.rerender({ layout: "picture_top", drawing: opened });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).toHaveBeenCalledTimes(2);
    expect(render).toHaveBeenLastCalledWith(opened, "hardcover_8_5x8_5", "picture_top", undefined);
  });

  it("loads the saved picture once and draws on top of it for every save", async () => {
    loadBase.mockClear();
    const save = vi.fn(async () => true);
    const hook = setup(save, emptyDrawing, "/media/token-1");
    const one = withSun(emptyDrawing, "a");
    hook.rerender({ layout: "picture_top", drawing: one });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    hook.rerender({ layout: "picture_top", drawing: withSun(one, "b") });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).toHaveBeenCalledTimes(2);
    expect(loadBase).toHaveBeenCalledTimes(1);
    expect(loadBase).toHaveBeenCalledWith("/media/token-1");
    expect(render).toHaveBeenLastCalledWith(expect.anything(), "hardcover_8_5x8_5", "picture_top", picture);
  });

  it("keeps the picture it opened on when the page re-renders with a newer picture URL (SS-76)", async () => {
    loadBase.mockClear();
    const save = vi.fn(async () => true);
    const hook = renderHook(
      ({ drawing, baseUrl }) => useDrawingAutosave({ drawing, trim: "hardcover_8_5x8_5", layout: "picture_top", save, baseUrl, render, loadBase }),
      { initialProps: { drawing: emptyDrawing, baseUrl: "/media/token-1" as string | undefined } },
    );
    const one = withSun(emptyDrawing, "a");
    hook.rerender({ drawing: one, baseUrl: "/media/token-1" });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    // The page re-rendered in place (history opened): the URL now points at the drawing just saved.
    hook.rerender({ drawing: withSun(one, "b"), baseUrl: "/media/token-2" });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(loadBase).toHaveBeenCalledTimes(1);
    expect(loadBase).toHaveBeenCalledWith("/media/token-1");
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("saves nothing when the saved picture can't be loaded, so it's never lost", async () => {
    const save = vi.fn(async () => true);
    const hook = setup(save, emptyDrawing, "/media/expired", vi.fn(async () => Promise.reject(new Error("gone"))));
    hook.rerender({ layout: "picture_top", drawing: withSun(emptyDrawing, "a") });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).not.toHaveBeenCalled();
  });

  it("a restore's flush sends the waiting drawing and waits for the save in flight (SS-76)", async () => {
    let finish: (ok: boolean) => void = () => undefined;
    const save = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const hook = setup(save);
    hook.rerender({ layout: "picture_top", drawing: withSun(emptyDrawing, "a") });
    let flushed = false;
    const flushing = flushPendingSaves().then(() => (flushed = true));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(save).toHaveBeenCalledTimes(1);
    expect(flushed).toBe(false);
    await act(async () => {
      finish(true);
      await flushing;
    });
    expect(flushed).toBe(true);
  });

  it("a flush reports a drawing that didn't save, and keeps it waiting to try again (SS-76)", async () => {
    const save = vi.fn(async () => false);
    const hook = setup(save);
    hook.rerender({ layout: "picture_top", drawing: withSun(emptyDrawing, "a") });
    let result: boolean | undefined;
    await act(async () => {
      result = await flushPendingSaves();
    });
    expect(result).toBe(false);
    save.mockResolvedValue(true);
    await act(async () => {
      result = await flushPendingSaves();
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(result).toBe(true);
  });

  it("an undo back to an empty canvas after a failed save leaves nothing unsaved (SS-76)", async () => {
    const save = vi.fn(async () => false);
    const hook = setup(save);
    hook.rerender({ layout: "picture_top", drawing: withSun(emptyDrawing, "a") });
    let result: boolean | undefined;
    await act(async () => {
      result = await flushPendingSaves();
    });
    expect(result).toBe(false);
    hook.rerender({ layout: "picture_top", drawing: emptyDrawing });
    await act(async () => {
      result = await flushPendingSaves();
    });
    expect(result).toBe(true);
  });

  it("loads the saved picture again after a failed load, on the next save (SS-76)", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(picture);
    const save = vi.fn(async () => true);
    const hook = setup(save, emptyDrawing, "/media/token-1", load);
    hook.rerender({ layout: "picture_top", drawing: withSun(emptyDrawing, "a") });
    let result: boolean | undefined;
    await act(async () => {
      result = await flushPendingSaves();
    });
    expect(result).toBe(false);
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      result = await flushPendingSaves();
    });
    expect(result).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenLastCalledWith("/media/token-1");
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("while a restore holds drawing saves, nothing new is sent, not even when the page is left (SS-76)", async () => {
    const save = vi.fn(async () => true);
    const hook = setup(save);
    const release = holdDrawingSaves();
    hook.rerender({ layout: "picture_top", drawing: withSun(emptyDrawing, "a") });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS * 2));
    window.dispatchEvent(new Event("pagehide"));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(save).not.toHaveBeenCalled();
    release();
    // Released (the restore failed): the waiting drawing goes when the page is left.
    window.dispatchEvent(new Event("pagehide"));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("sends a waiting change at once when the editor closes or the tab is hidden", async () => {
    const save = vi.fn(async () => true);
    const hook = setup(save);
    const one = withSun(emptyDrawing, "a");
    hook.rerender({ layout: "picture_top", drawing: one });
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    visibility.mockRestore();
    expect(save).toHaveBeenCalledTimes(1);
    const two = withSun(one, "b");
    hook.rerender({ layout: "picture_top", drawing: two });
    hook.unmount();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(save).toHaveBeenCalledTimes(2);
    expect(render).toHaveBeenLastCalledWith(two, "hardcover_8_5x8_5", "picture_top", undefined);
  });

  it("doesn't send an undone drawing when the editor closes before the pause", async () => {
    const save = vi.fn(async () => true);
    const hook = setup(save);
    hook.rerender({ layout: "picture_top", drawing: withSun(emptyDrawing, "a") });
    hook.rerender({ layout: "picture_top", drawing: emptyDrawing });
    hook.unmount();
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).not.toHaveBeenCalled();
  });

  it("saves nothing while the layout has no picture, then saves on a picture layout again", async () => {
    const save = vi.fn(async () => true);
    const hook = setup(save, emptyDrawing, "/media/token-1");
    const one = withSun(emptyDrawing, "a");
    hook.rerender({ layout: "text_only", drawing: one });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).not.toHaveBeenCalled();
    const again = setup(save, emptyDrawing, "/media/token-1");
    again.rerender({ layout: "text_only", drawing: one });
    again.rerender({ layout: "full_bleed", drawing: one });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenLastCalledWith(one, "hardcover_8_5x8_5", "full_bleed", picture);
  });

  it("keeps a drawing made before switching to words only, and sends it with its picture layout when the editor closes", async () => {
    const save = vi.fn(async () => true);
    const hook = setup(save, emptyDrawing, "/media/token-1");
    const one = withSun(emptyDrawing, "a");
    hook.rerender({ layout: "picture_top", drawing: one });
    hook.rerender({ layout: "text_only", drawing: one });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).not.toHaveBeenCalled();
    hook.unmount();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(save).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenLastCalledWith(one, "hardcover_8_5x8_5", "picture_top", picture);
  });

  it("doesn't save an empty drawing", async () => {
    const save = vi.fn(async () => true);
    const hook = setup(save, withSun(emptyDrawing, "a"));
    hook.rerender({ layout: "picture_top", drawing: emptyDrawing });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).not.toHaveBeenCalled();
  });

  it("runs one save at a time, then saves only the newest waiting drawing", async () => {
    let finish: (ok: boolean) => void = () => {};
    const save = vi.fn(() => new Promise<boolean>((r) => (finish = r)));
    const hook = setup(save);
    const one = withSun(emptyDrawing, "a");
    hook.rerender({ layout: "picture_top", drawing: one });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    const two = withSun(one, "b");
    const three = withSun(two, "c");
    hook.rerender({ layout: "picture_top", drawing: two });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    hook.rerender({ layout: "picture_top", drawing: three });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish(true);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(render).toHaveBeenLastCalledWith(three, "hardcover_8_5x8_5", "picture_top", undefined);
  });
});
