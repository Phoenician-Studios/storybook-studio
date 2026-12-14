import type { Drawing } from "./types";

/**
 * Undo and redo for one drawing session, with no limit. Drawings are
 * immutable, so each entry shares everything it didn't change.
 */
export interface History {
  readonly past: readonly Drawing[];
  readonly present: Drawing;
  readonly future: readonly Drawing[];
}

export function startHistory(present: Drawing): History {
  return { past: [], present, future: [] };
}

/** Record a new drawing. Clears redo, as any new action does. */
export function commit(history: History, next: Drawing): History {
  if (next === history.present) return history;
  return { past: [...history.past, history.present], present: next, future: [] };
}

export function undo(history: History): History {
  const previous = history.past.at(-1);
  if (!previous) return history;
  return { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] };
}

export function redo(history: History): History {
  const [next, ...rest] = history.future;
  if (!next) return history;
  return { past: [...history.past, history.present], present: next, future: rest };
}

export const canUndo = (history: History): boolean => history.past.length > 0;
export const canRedo = (history: History): boolean => history.future.length > 0;
