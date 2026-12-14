"use client";

import type { LayoutId, TrimId } from "@storybook-studio/book-layout";
import { useEffect, useRef } from "react";
import { itemCount } from "@/lib/drawing/edit";
import { renderForPrint } from "@/lib/drawing/export";
import type { Drawing } from "@/lib/drawing/types";

/** How long drawing pauses before the picture is exported and saved. */
export const DRAWING_SAVE_DELAY_MS = 2000;

/** Saves the page's picture: upload the PNG and put it on the page. False if it didn't save. */
export type SaveDrawing = (png: Blob) => Promise<boolean>;

/** Renders the print PNG (300 DPI, trim plus bleed) in the browser. */
export async function drawingPng(drawing: Drawing, trim: TrimId, layout: LayoutId): Promise<Blob> {
  const { canvas } = renderForPrint(
    (width, height) => {
      const c = document.createElement("canvas");
      c.width = width;
      c.height = height;
      return c;
    },
    drawing,
    trim,
    layout,
  );
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG export failed"))), "image/png"));
}

interface Pending {
  readonly drawing: Drawing;
  readonly layout: LayoutId;
}

/**
 * Saves the drawing a short while after it last changed (SS-73 step 4). One
 * save at a time: while one is in flight only the newest drawing waits, so an
 * older picture never lands after a newer one. An empty drawing isn't saved.
 * The drawing it opened with isn't saved again until the child changes it
 * (an undo back to it after a change is saved).
 */
export function useDrawingAutosave({
  drawing,
  trim,
  layout,
  save,
  delayMs = DRAWING_SAVE_DELAY_MS,
  render = drawingPng,
}: {
  drawing: Drawing;
  trim: TrimId;
  layout: LayoutId;
  save: SaveDrawing | undefined;
  delayMs?: number;
  /** Tests pass a fake: jsdom has no canvas. */
  render?: (drawing: Drawing, trim: TrimId, layout: LayoutId) => Promise<Blob>;
}): void {
  const opened = useRef(drawing);
  // Once the drawing has moved away from the one it opened with, every
  // change saves, including undo all the way back to it.
  const edited = useRef(false);
  const queue = useRef<{ pending: Pending | null; running: boolean }>({ pending: null, running: false });

  useEffect(() => {
    if (save === undefined) return;
    if (drawing !== opened.current) edited.current = true;
    if (!edited.current || itemCount(drawing) === 0) return;
    const timer = setTimeout(() => {
      const q = queue.current;
      q.pending = { drawing, layout };
      if (q.running) return;
      q.running = true;
      void (async () => {
        while (q.pending) {
          const next = q.pending;
          q.pending = null;
          try {
            await save(await render(next.drawing, trim, next.layout));
          } catch {
            // Left as it is: the next change tries again.
          }
        }
        q.running = false;
      })();
    }, delayMs);
    return () => clearTimeout(timer);
  }, [drawing, layout, trim, save, delayMs, render]);
}
