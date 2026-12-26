// Saves still to land before another action changes the same data (SS-90):
// taking a suggestion replaces the page's words on the server, so any words
// the editor hasn't sent yet must be saved first, or they would land after
// and overwrite the suggestion. Editors register a flush; actions await
// `flushPendingSaves()` before they run. Client-side only, per tab.

/** Resolves once its saves have landed: false if one failed (what it holds is still unsaved). */
type Flush = () => Promise<boolean | void>;

const flushes = new Set<Flush>();

/** Register a flush; returns the function that unregisters it. */
export function registerPendingSave(flush: Flush): () => void {
  flushes.add(flush);
  return () => {
    flushes.delete(flush);
  };
}

/** Whether an open screen may hold work to save. False on a screen that saves nothing. */
export function hasPendingSaves(): boolean {
  return flushes.size > 0;
}

/**
 * Send everything waiting and resolve once every save in flight has finished:
 * true when all landed, false when one failed (its work is still only on
 * screen, so an action that replaces it should stop, SS-76).
 */
export async function flushPendingSaves(): Promise<boolean> {
  const results = await Promise.all([...flushes].map((flush) => flush()));
  return results.every((ok) => ok !== false);
}

type ReplaceWords = (text: string) => void;

// Per page: a late answer for one page never reaches another page's editor.
const replacers = new Map<string, Set<ReplaceWords>>();

function add<T>(map: Map<string, Set<T>>, pageId: string, value: T): () => void {
  const set = map.get(pageId) ?? new Set<T>();
  set.add(value);
  map.set(pageId, set);
  return () => {
    set.delete(value);
    if (set.size === 0 && map.get(pageId) === set) map.delete(pageId);
  };
}

/**
 * Register how the open editor of `pageId` shows words the server just
 * saved for it (taking a suggestion, SS-90), in place: no reload, so its
 * other unsaved work (a drawing) stays. Returns the function that unregisters it.
 */
export function registerWordsReplacer(pageId: string, replace: ReplaceWords): () => void {
  return add(replacers, pageId, replace);
}

/** Show `text` as `pageId`'s words in its open editor, as already saved. No editor of that page open: nothing. */
export function replacePageWords(pageId: string, text: string): void {
  for (const replace of replacers.get(pageId) ?? []) replace(text);
}

/** With `checkOnly`, only says whether the editor would take the words. */
type AppendWords = (words: string, checkOnly?: boolean) => boolean;

const appenders = new Map<string, Set<AppendWords>>();

/**
 * Register how the open editor of `pageId` adds words after its own (voice
 * typing, SS-72): the words join the page like typed words and are saved
 * by the editor's own autosave. The appender returns false when the words
 * can't be changed (locked, or someone else's). Returns the function that
 * unregisters it.
 */
export function registerWordsAppender(pageId: string, append: AppendWords): () => void {
  return add(appenders, pageId, append);
}

/** Add `words` after `pageId`'s words in its open editor. False when no editor took them. */
export function appendPageWords(pageId: string, words: string): boolean {
  let taken = false;
  for (const append of appenders.get(pageId) ?? []) taken = append(words) || taken;
  return taken;
}

/** With `checkOnly`, only says whether the editor would take the words. */
type SetWords = (words: string, checkOnly?: boolean) => boolean;

const setters = new Map<string, Set<SetWords>>();

/**
 * Register how the open editor of `pageId` puts new words in place of all its
 * own (a parent's new version of the page, SS-238), as an ordinary edit the
 * editor's own autosave sends, so the page's history keeps the old ones. The
 * setter returns false when the words can't be changed (locked, or someone
 * else's) or the new ones don't fit. Returns the function that unregisters it.
 */
export function registerWordsSetter(pageId: string, set: SetWords): () => void {
  return add(setters, pageId, set);
}

/** Put `words` in place of `pageId`'s words in its open editor. False when no editor took them. */
export function setPageWords(pageId: string, words: string): boolean {
  for (const set of setters.get(pageId) ?? []) {
    // One page has one editor; stop at the first that took them.
    if (set(words)) return true;
  }
  return false;
}

/**
 * Whether `pageId`'s open editor would take `words`, after its own or (with
 * `replace`) in place of them: checked before an AI draft is logged as kept,
 * so a page the draft doesn't fit on is never credited to it (SS-240).
 */
export function pageWordsFit(pageId: string, words: string, replace: boolean): boolean {
  const takers = replace ? setters : appenders;
  return [...(takers.get(pageId) ?? [])].some((take) => take(words, true));
}

type SwapWord = (from: string, to: string) => boolean;

const swappers = new Map<string, Set<SwapWord>>();

/**
 * Register how the open editor of `pageId` swaps one of its words for
 * another (the word helper, SS-78): the first place `from` stands as a whole
 * word becomes `to`, as an ordinary edit the editor's own autosave sends.
 * Only ever called from the child's tap on "Use". The swapper returns false
 * when nothing changed (the word is gone, the words are locked or someone
 * else's, or the new word doesn't fit). Returns the function that
 * unregisters it.
 */
export function registerWordSwapper(pageId: string, swap: SwapWord): () => void {
  return add(swappers, pageId, swap);
}

/** Swap `from` for `to` in `pageId`'s open editor. False when no editor changed anything. */
export function swapPageWord(pageId: string, from: string, to: string): boolean {
  for (const swap of swappers.get(pageId) ?? []) {
    // One page has one editor; stop at the first that changed its words.
    if (swap(from, to)) return true;
  }
  return false;
}

type Lock = (locked: boolean) => void;

const locks = new Map<string, Set<Lock>>();
// How many holders keep each page's words locked: the words unlock only when all have let go.
const holders = new Map<string, number>();

/** Register how the open editor of `pageId` stops (and allows again) changes to its words; told the current state at once. */
export function registerWordsLock(pageId: string, lock: Lock): () => void {
  lock((holders.get(pageId) ?? 0) > 0);
  return add(locks, pageId, lock);
}

function tell(pageId: string): void {
  const locked = (holders.get(pageId) ?? 0) > 0;
  for (const lock of locks.get(pageId) ?? []) lock(locked);
}

/**
 * Lock `pageId`'s words in its open editor until the returned release is
 * called. Taking a suggestion (SS-90) holds the lock from before the flush
 * until its new words are in, so nothing typed meanwhile can be saved over
 * them. Overlapping holders (two suggestions taken at once) keep the words
 * locked until the last one lets go. Releasing twice does nothing.
 */
export function lockPageWords(pageId: string): () => void {
  holders.set(pageId, (holders.get(pageId) ?? 0) + 1);
  tell(pageId);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const left = (holders.get(pageId) ?? 1) - 1;
    if (left > 0) holders.set(pageId, left);
    else holders.delete(pageId);
    tell(pageId);
  };
}

// Drawing saves held back (SS-76): a restore replaces the page's picture on
// the server, so from just before it starts until it's done, the drawing
// autosave sends nothing new (what was already waiting is flushed through
// `flushPendingSaves`, which a hold doesn't stop). A change made meanwhile
// stays waiting and goes with the next change, or is dropped by the reload
// that shows the restored page.
let drawingHolds = 0;

/** True while a restore holds drawing saves back. */
export function drawingSavesHeld(): boolean {
  return drawingHolds > 0;
}

/** Hold the drawing autosave's new sends until the returned release is called. Releasing twice does nothing. */
export function holdDrawingSaves(): () => void {
  drawingHolds += 1;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    drawingHolds -= 1;
  };
}
