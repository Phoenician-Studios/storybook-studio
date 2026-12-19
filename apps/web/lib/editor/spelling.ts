/** A word in the page text that the dictionary doesn't know. */
export interface Misspelling {
  /** Offset of the first character within the text it was found in. */
  readonly from: number;
  /** Offset just past the last character. */
  readonly to: number;
  readonly word: string;
}

// Letters, with inner apostrophes ("don't", "Pip's"). Numbers are never checked.
const WORD = /\p{L}+(?:['’]\p{L}+)*/gu;

/** Every word in `text`, with its position. */
export function wordsIn(text: string): Misspelling[] {
  return Array.from(text.matchAll(WORD), (m) => ({
    from: m.index,
    to: m.index + m[0].length,
    word: m[0],
  }));
}

/**
 * The words in `text` that `isMisspelled` flags. Only reports them: nothing
 * here, or anywhere in the editor, changes the child's words without a tap.
 */
export function findMisspellings(
  text: string,
  isMisspelled: (word: string) => boolean,
): Misspelling[] {
  return wordsIn(text).filter((w) => isMisspelled(w.word));
}

/** Curly apostrophes are checked as straight ones, the form the dictionary uses. */
export function normalizeWord(word: string): string {
  return word.replace(/’/g, "'");
}

/**
 * `text` with the first whole-word `from` swapped for `to` (the word helper,
 * SS-78), or null when `from` isn't one of its words. Never matches inside a
 * longer word ("big" in "bigger").
 */
export function swapFirstWord(text: string, from: string, to: string): string | null {
  const hit = wordsIn(text).find((w) => w.word === from);
  if (hit === undefined) return null;
  return `${text.slice(0, hit.from)}${to}${text.slice(hit.to)}`;
}
