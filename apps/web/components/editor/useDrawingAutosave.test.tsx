// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addItem } from "@/lib/drawing/edit";
import { emptyDrawing, type Drawing } from "@/lib/drawing/types";
import { DRAWING_SAVE_DELAY_MS, useDrawingAutosave } from "./useDrawingAutosave";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const layerId = emptyDrawing.layers[0]!.id;
const withSun = (d: Drawing, id: string) => addItem(d, layerId, { kind: "sticker", id, sticker: "sun", x: 1, y: 1, size: 1 });
const render = vi.fn(async (d: Drawing) => new Blob([JSON.stringify(d)], { type: "image/png" }));

function setup(save: (png: Blob) => Promise<boolean>, initial: Drawing = emptyDrawing) {
  return renderHook(({ drawing }) => useDrawingAutosave({ drawing, trim: "hardcover_8_5x8_5", layout: "picture_top", save, render }), {
    initialProps: { drawing: initial },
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
    hook.rerender({ drawing: one });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS / 2));
    hook.rerender({ drawing: two });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenLastCalledWith(two, "hardcover_8_5x8_5", "picture_top");
  });

  it("saves an undo back to the drawing it opened with, once it was changed", async () => {
    const save = vi.fn(async () => true);
    const opened = withSun(emptyDrawing, "a");
    const hook = setup(save, opened);
    hook.rerender({ drawing: withSun(opened, "b") });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    hook.rerender({ drawing: opened });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).toHaveBeenCalledTimes(2);
    expect(render).toHaveBeenLastCalledWith(opened, "hardcover_8_5x8_5", "picture_top");
  });

  it("doesn't save an empty drawing", async () => {
    const save = vi.fn(async () => true);
    const hook = setup(save, withSun(emptyDrawing, "a"));
    hook.rerender({ drawing: emptyDrawing });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).not.toHaveBeenCalled();
  });

  it("runs one save at a time, then saves only the newest waiting drawing", async () => {
    let finish: (ok: boolean) => void = () => {};
    const save = vi.fn(() => new Promise<boolean>((r) => (finish = r)));
    const hook = setup(save);
    const one = withSun(emptyDrawing, "a");
    hook.rerender({ drawing: one });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    const two = withSun(one, "b");
    const three = withSun(two, "c");
    hook.rerender({ drawing: two });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    hook.rerender({ drawing: three });
    await act(async () => vi.advanceTimersByTimeAsync(DRAWING_SAVE_DELAY_MS));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish(true);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(render).toHaveBeenLastCalledWith(three, "hardcover_8_5x8_5", "picture_top");
  });
});
