"use client";

import { pageGeometry, type LayoutId, type TrimId } from "@storybook-studio/book-layout";
import { useEffect, useRef, useState } from "react";
import { itemCount } from "@/lib/drawing/edit";
import { noteActionError } from "@/lib/outdatedPage";
import { renderForPrint } from "@/lib/drawing/export";
import type { Drawing } from "@/lib/drawing/types";
import { drawingSavesHeld, registerPendingSave } from "@/lib/editor/pendingSaves";
import { useSaveReporter } from "@/lib/editor/saveState";

/** How long drawing pauses before the picture is exported and saved. */
export const DRAWING_SAVE_DELAY_MS = 2000;

/** Saves the page's picture: upload the PNG and put it on the page. False if it didn't save. */
export type SaveDrawing = (png: Blob) => Promise<boolean>;

function newCanvas(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  return c;
}

/** Loads the page's saved picture once, as pixels kept in memory (its URL stops working after the next save). */
export async function loadSavedPicture(url: string): Promise<CanvasImageSource> {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) throw new Error("Saved picture didn't load");
  return createImageBitmap(await response.blob());
}

/**
 * Renders the print PNG (300 DPI, the layout's bleed box: the whole page) in
 * the browser. When the page already had a saved picture (`base`), it goes
 * underneath whole, never clipped to the current layout's picture box, so
 * switching layouts and drawing more never crops away what was saved. The
 * new drawing is clipped to the picture box as `renderForPrint` draws it.
 * The file is the page's height at 300 DPI, starting at its left bleed edge,
 * and at least the page's width.
 */
export async function drawingPng(drawing: Drawing, trim: TrimId, layout: LayoutId, base?: CanvasImageSource): Promise<Blob> {
  const { canvas, width, height } = renderForPrint(newCanvas, drawing, trim, layout);
  let out = canvas;
  if (base !== undefined) {
    // Same pixels per inch, from the page's left edge. A spread's picture saved
    // again on a single-page layout keeps its right half too: the file is as
    // wide as the widest picture it holds, and only the page's own width shows.
    const size = base as { width?: unknown; height?: unknown };
    const baseW = typeof size.width === "number" ? size.width : width;
    const baseH = typeof size.height === "number" ? size.height : height;
    const scaledW = Math.round(baseW * (height / baseH));
    out = newCanvas(Math.max(width, scaledW), height);
    const ctx = out.getContext("2d");
    if (!ctx) throw new Error("No 2D canvas context for the print export");
    ctx.drawImage(base, 0, 0, scaledW, height);
    ctx.drawImage(canvas, 0, 0);
  }
  return new Promise((resolve, reject) => out.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG export failed"))), "image/png"));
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
 * (an undo back to it after a change is saved). Nothing is saved while the
 * layout has no picture (words only), so the page's picture is never blanked.
 *
 * A change still waiting is sent at once when the editor closes (another
 * page, the plan) or the tab is hidden or left, so moving on never drops it.
 * The page's saved picture is loaded once when the editor opens and kept for
 * every later save. If it can't be loaded, nothing is saved, so the saved
 * picture is never lost under a new one.
 *
 * Another action that replaces the picture (a restore, SS-76) awaits
 * `flushPendingSaves()`, which sends what waits and resolves once the queue
 * is idle, and holds new sends back while it runs (`holdDrawingSaves`).
 */
export function useDrawingAutosave({
  drawing,
  trim,
  layout,
  save,
  baseUrl,
  delayMs = DRAWING_SAVE_DELAY_MS,
  render = drawingPng,
  loadBase = loadSavedPicture,
}: {
  drawing: Drawing;
  trim: TrimId;
  layout: LayoutId;
  save: SaveDrawing | undefined;
  /** The page's saved picture, drawn underneath (see `drawingPng`). */
  baseUrl?: string;
  delayMs?: number;
  /** Tests pass fakes: jsdom has no canvas. */
  render?: (drawing: Drawing, trim: TrimId, layout: LayoutId, base?: CanvasImageSource) => Promise<Blob>;
  loadBase?: (url: string) => Promise<CanvasImageSource>;
}): void {
  const report = useSaveReporter();
  const opened = useRef(drawing);
  // Once the drawing has moved away from the one it opened with, every
  // change saves, including undo all the way back to it.
  const edited = useRef(false);
  // `failed`: the last save didn't land, so its drawing is only on screen (SS-76).
  const queue = useRef<{ pending: Pending | null; running: boolean; failed: boolean; idle: ((ok: boolean) => void)[] }>({
    pending: null,
    running: false,
    failed: false,
    idle: [],
  });
  // The change waiting for its timer, sent at once if the editor closes first.
  const scheduled = useRef<Pending | null>(null);
  const base = useRef<Promise<CanvasImageSource | undefined> | null>(null);
  const latest = useRef({ save, trim, render });
  // The layout the drawing was last seen on with a picture box.
  const lastPictureLayout = useRef<LayoutId | null>(null);
  useEffect(() => {
    if (pageGeometry(trim, layout).picture) lastPictureLayout.current = layout;
  }, [trim, layout]);

  useEffect(() => {
    latest.current = { save, trim, render };
  }, [save, trim, render]);

  // The picture underneath is the one the editor opened on, for the whole
  // session: a later URL for the page's picture (the page re-rendered in
  // place, for example opening its history, SS-76, or taking a suggestion)
  // already holds this session's objects, so drawing it under them again
  // would bake them in twice.
  const baseStarted = useRef(false);
  // Loads the picture the editor opened on; a failed load is tried again by the next save.
  const openedBase = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (baseStarted.current) return;
    baseStarted.current = true;
    if (baseUrl === undefined) {
      base.current = Promise.resolve(undefined);
      return;
    }
    const load = () => {
      const loading = loadBase(baseUrl);
      // Keep the rejection for the save to see, without an unhandled-rejection warning.
      loading.catch(() => undefined);
      base.current = loading;
    };
    openedBase.current = load;
    load();
  }, [baseUrl, loadBase]);

  // Stable: reads only refs, so the unmount and page-event handlers can use it.
  const [send] = useState(() => (next: Pending) => {
    const q = queue.current;
    q.pending = next;
    if (q.running) return;
    q.running = true;
    report("saving");
    void (async () => {
      while (q.pending) {
        const item = q.pending;
        q.pending = null;
        const { save: saveNow, trim: trimNow, render: renderNow } = latest.current;
        if (saveNow === undefined) continue;
        let ok = false;
        try {
          let under: CanvasImageSource | undefined;
          try {
            under = await (base.current ?? Promise.resolve(undefined));
          } catch (error) {
            // The saved picture didn't load: nothing is saved over it, and the next save loads it again.
            openedBase.current?.();
            throw error;
          }
          ok = await saveNow(await renderNow(item.drawing, trimNow, item.layout, under));
        } catch (error) {
          noteActionError(error);
          // Not saved: the saved picture stays as it was, and the next change tries again.
        }
        q.failed = !ok;
        // Not saved and nothing newer: it waits again, so leaving the page or a flush retries it.
        if (!ok && !q.pending && !scheduled.current) scheduled.current = item;
      }
      q.running = false;
      report(scheduled.current && !q.failed ? "saving" : q.failed ? "failed" : "saved");
      for (const resolve of q.idle.splice(0)) resolve(!q.failed);
    })();
  });

  // Only whether it can save: the callback is a new one on every render, and a
  // render alone (the save state changing, say) must not save the same drawing again.
  const canSave = save !== undefined;
  useEffect(() => {
    // Whatever was waiting is replaced by this drawing, or dropped when this
    // one isn't saved (for example an undo back to an empty canvas).
    scheduled.current = null;
    if (!canSave) return;
    if (drawing !== opened.current) edited.current = true;
    // Nothing to save (an undo back to an empty canvas, say) and nothing in
    // flight: nothing unsaved is left, so an earlier failure no longer counts (SS-76).
    const nothingLeft = () => {
      const q = queue.current;
      if (q.running || q.pending || scheduled.current) return;
      q.failed = false;
      report("saved");
    };
    if (!edited.current || itemCount(drawing) === 0) {
      nothingLeft();
      return;
    }
    // A layout with no picture (words only) prints none: saving it would put a
    // blank file over the page's picture. The drawing waits instead, rendered
    // with the last picture layout, and still goes if the editor closes.
    if (!pageGeometry(trim, layout).picture) {
      const pictureLayout = lastPictureLayout.current;
      if (pictureLayout) scheduled.current = { drawing, layout: pictureLayout };
      else nothingLeft();
      // Kept for a layout with a picture, or for leaving the page: nothing is being saved now.
      if (!queue.current.running) report("saved");
      return;
    }
    const pending = { drawing, layout };
    scheduled.current = pending;
    report("saving");
    const timer = setTimeout(() => {
      // A restore is replacing the picture (SS-76): keep this waiting instead.
      if (drawingSavesHeld()) return;
      scheduled.current = null;
      send(pending);
    }, delayMs);
    return () => clearTimeout(timer);
  }, [drawing, layout, trim, canSave, delayMs, send, report]);

  useEffect(() => {
    const sendNow = () => {
      const waiting = scheduled.current;
      scheduled.current = null;
      if (waiting) send(waiting);
    };
    // Leaving or hiding the page sends what waits, unless a restore holds it back (SS-76).
    const sendWaiting = () => {
      if (!drawingSavesHeld()) sendNow();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") sendWaiting();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", sendWaiting);
    // Before another action replaces the picture (a restore, SS-76): send what
    // waits and resolve once every drawing save has landed.
    const unregister = registerPendingSave(() => {
      sendNow();
      const q = queue.current;
      if (!q.running) return Promise.resolve(!q.failed);
      return new Promise<boolean>((resolve) => q.idle.push(resolve));
    });
    return () => {
      unregister();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", sendWaiting);
      sendWaiting();
    };
  }, [send]);
}
