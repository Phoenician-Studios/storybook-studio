import nspell from "nspell";
import { normalizeWord } from "./spelling";

/**
 * Checks spelling. The editor only depends on this interface, so tests can
 * use the dictionary directly and the browser can use a worker.
 */
export interface Speller {
  /** Which of `words` the dictionary doesn't know. */
  misspelled(words: readonly string[]): Promise<string[]>;
  /** Suggested spellings for one word, best first. */
  suggest(word: string): Promise<string[]>;
}

const MAX_SUGGESTIONS = 3;

/** A speller backed by a Hunspell dictionary, in the same thread. */
export function createDictionarySpeller(aff: Uint8Array | string, dic: Uint8Array | string): Speller {
  const spell = nspell(toText(aff), toText(dic));
  return {
    misspelled: async (words) => words.filter((w) => !spell.correct(normalizeWord(w))),
    suggest: async (word) => spell.suggest(normalizeWord(word)).slice(0, MAX_SUGGESTIONS),
  };
}

function toText(data: Uint8Array | string): string {
  return typeof data === "string" ? data : new TextDecoder().decode(data);
}
