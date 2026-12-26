"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

// Whether everything on the page editor is saved (SS-244). Saving is
// automatic, so the author needs to see that it happened: each thing that
// saves (the words, the drawing, the layout) says where it stands, and the
// save bar shows the one that matters most. Client-side only, per tab.

export type SaveState = "saved" | "saving" | "failed";

const states = new Map<symbol, SaveState>();
const listeners = new Set<() => void>();

function current(): SaveState {
  const all = [...states.values()];
  return all.includes("saving") ? "saving" : all.includes("failed") ? "failed" : "saved";
}

function changed(): void {
  for (const listener of listeners) listener();
}

/** The state of every save on screen together: saving while any runs or waits, failed when one didn't land. */
export function useSaveState(): SaveState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    current,
    () => "saved",
  );
}

/**
 * A stable function that reports one saver's state. Reports after its
 * component is gone are ignored: that page is no longer the one on screen.
 * Call it before the effects that report, so it is open when they run.
 */
export function useSaveReporter(): (state: SaveState) => void {
  const open = useRef(false);
  const [saver] = useState(() => Symbol("saver"));
  const [report] = useState(() => (state: SaveState) => {
    if (!open.current || (states.get(saver) ?? "saved") === state) return;
    states.set(saver, state);
    changed();
  });
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
      if (states.delete(saver)) changed();
    };
  }, [saver]);
  return report;
}
