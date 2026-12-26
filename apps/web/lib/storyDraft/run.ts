// Story drafts being written, kept for the tab rather than one screen (SS-247):
// writing takes a while and fills the whole book, so the author may open
// another page, or come back, before it ends. Every open screen of the book
// joins the same run instead of starting a second one or missing its words.
// Client-side only, per tab.

import type { StoryDraftWriteResult } from "./types";

/** Never rejects: a failure is a result. */
export type StoryDraftRun = Promise<StoryDraftWriteResult>;

const runs = new Map<string, StoryDraftRun>();
const listeners = new Map<string, Set<(run: StoryDraftRun) => void>>();
// Words saved on pages that no open editor has shown yet: a page can load
// while still empty and open just after the run ends.
const unseen = new Map<string, string>();

/** The run writing `bookId` now, if any. */
export function currentStoryDraft(bookId: string): StoryDraftRun | undefined {
  return runs.get(bookId);
}

/** Start writing `bookId`, or join the run already writing it. Open pages hear of it before `work` begins. */
export function startStoryDraft(bookId: string, work: () => StoryDraftRun): StoryDraftRun {
  const running = runs.get(bookId);
  if (running) return running;
  const run = Promise.resolve()
    .then(work)
    .then(
      (result) => {
        if (result.ok) for (const page of result.filled) unseen.set(page.pageId, page.words);
        return result;
      },
      (): StoryDraftWriteResult => ({ ok: false, reason: "unavailable" }),
    )
    .finally(() => runs.delete(bookId));
  runs.set(bookId, run);
  for (const listen of listeners.get(bookId) ?? []) listen(run);
  return run;
}

/** Hear of each run on `bookId`, the current one at once. Returns the function that stops it. */
export function onStoryDraft(bookId: string, listen: (run: StoryDraftRun) => void): () => void {
  const set = listeners.get(bookId) ?? new Set();
  set.add(listen);
  listeners.set(bookId, set);
  const running = runs.get(bookId);
  if (running) listen(running);
  return () => {
    set.delete(listen);
    if (set.size === 0 && listeners.get(bookId) === set) listeners.delete(bookId);
  };
}

/** The words a run put on `pageId` that no editor has shown yet. Given once. */
export function takeDraftedWords(pageId: string): string | undefined {
  const words = unseen.get(pageId);
  unseen.delete(pageId);
  return words;
}
