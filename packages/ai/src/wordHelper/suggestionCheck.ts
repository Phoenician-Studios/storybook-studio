import { maxWordSuggestions, wordHelperNone, type WordHelperKind } from "./request";
import { soundsLikeSameWord } from "./soundSpelling";

// The check every word helper output must pass (SS-78). The helper offers
// single words for words the child already wrote; it never rewrites. So an
// answer is kept only when every line is `their word => one word`, their
// word really is on the page, and (for spelling) the suggestion is plainly
// the same word spelled another way. Anything else is thrown away.
//
// Linear: one pass over a short answer, one anchored regex per word whose
// classes don't overlap (no backtracking), and a small table for the
// spelling comparison over words of at most 24 letters.

/** One offer: swap `from` (a word on the page, exactly as written) for `to`. Nothing is applied until the child taps it. */
export interface WordSuggestion {
  readonly from: string;
  readonly to: string;
}

export const wordSuggestionRejections = ["too_long", "too_many", "not_a_pair", "not_a_word", "not_on_page", "same_word", "not_a_spelling"] as const;
export type WordSuggestionRejection = (typeof wordSuggestionRejections)[number];

export type WordSuggestionCheck =
  | { readonly ok: true; readonly suggestions: readonly WordSuggestion[] }
  | { readonly ok: false; readonly reason: WordSuggestionRejection };

/** The longest answer read: three short lines fit several times over. */
export const maxWordHelperOutputLength = 240;
export const maxSuggestedWordLength = 24;

/**
 * One word: letters, with apostrophes inside it ("don't"). The same shape the
 * editor treats as a word (apps/web/lib/editor/spelling.ts), so a suggestion
 * always names something the editor can find and swap. The letter and
 * apostrophe classes don't overlap, so the match is linear.
 */
const wordPattern = /^\p{L}+(?:['’]\p{L}+)*$/u;
const pageWordPattern = /\p{L}+(?:['’]\p{L}+)*/gu;

function isWord(value: string): boolean {
  return value.length > 0 && value.length <= maxSuggestedWordLength && wordPattern.test(value);
}

/** The words on the page, exactly as written. */
export function pageWords(text: string): ReadonlySet<string> {
  return new Set(text.match(pageWordPattern) ?? []);
}

const fold = (word: string) => word.toLowerCase().replace(/’/g, "'");

/** Length of the longest common subsequence of two short words. */
function commonLetters(a: string, b: string): number {
  let previous = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const row = [0];
    for (let j = 1; j <= b.length; j++) {
      row[j] = a[i - 1] === b[j - 1] ? (previous[j - 1] ?? 0) + 1 : Math.max(previous[j] ?? 0, row[j - 1] ?? 0);
    }
    previous = row;
  }
  return previous[b.length] ?? 0;
}

/**
 * True when `to` reads as another spelling of `from` ("nite" and "night",
 * "becuz" and "because"), not another word ("cat" and "dog"): most of the
 * child's letters are still there, in order, and the length is close.
 *
 * Very short words can't share two letters ("iz" and "is", "ov" and "of",
 * "u" and "you"), so for those one shared letter is enough when the words
 * start alike or the shorter one sits whole inside the longer.
 *
 * A word spelled by sound can share fewer letters still ("laff" and "laugh"),
 * so words with the same consonant sounds count too (SS-209).
 */
export function looksLikeRespelling(from: string, to: string): boolean {
  const a = fold(from);
  const b = fold(to);
  if (Math.abs(a.length - b.length) > 4) return false;
  if (soundsLikeSameWord(a, b)) return true;
  const shorter = Math.min(a.length, b.length);
  const shared = commonLetters(a, b);
  if (shorter <= 2) return shared >= 1 && (a[0] === b[0] || shared === shorter);
  return shared >= Math.max(2, Math.ceil(shorter * 0.6));
}

/** The one capital the helper offers: the word "I" is always written with one (SS-209). */
const isLoneI = (from: string, to: string) => from === "i" && to === "I";

/**
 * Check one model answer against the page's words. `NONE` (no suggestion)
 * passes with an empty list. A repeated word keeps its first suggestion.
 *
 * A spelling pair that isn't a respelling, or a pair that only changes
 * capitals (other than "i" to "I" for spelling), is dropped by itself: it is never shown, and
 * the other offers in the answer stay. Only when every pair was dropped is
 * the answer rejected (`not_a_spelling` or `same_word`), so it is asked for
 * again. Every other fault means the answer isn't the list we asked for, and
 * the whole answer goes.
 */
export function checkWordSuggestions(output: string, childText: string, kind: WordHelperKind): WordSuggestionCheck {
  const answer = output.trim();
  if (answer.length > maxWordHelperOutputLength) return { ok: false, reason: "too_long" };
  if (answer.toUpperCase() === wordHelperNone) return { ok: true, suggestions: [] };
  const lines = answer.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
  if (lines.length === 0) return { ok: true, suggestions: [] };
  if (lines.length > maxWordSuggestions) return { ok: false, reason: "too_many" };

  const onPage = pageWords(childText);
  const suggestions: WordSuggestion[] = [];
  const seen = new Set<string>();
  let dropped: WordSuggestionRejection | null = null;
  for (const line of lines) {
    const parts = line.split("=>");
    if (parts.length !== 2) return { ok: false, reason: "not_a_pair" };
    const from = (parts[0] ?? "").trim();
    const to = (parts[1] ?? "").trim();
    if (!isWord(from) || !isWord(to)) return { ok: false, reason: "not_a_word" };
    if (!onPage.has(from)) return { ok: false, reason: "not_on_page" };
    if (fold(from) === fold(to) && !(kind === "spelling" && isLoneI(from, to))) {
      dropped ??= "same_word";
      continue;
    }
    if (kind === "spelling" && !looksLikeRespelling(from, to)) {
      dropped = "not_a_spelling";
      continue;
    }
    if (seen.has(from)) continue;
    seen.add(from);
    suggestions.push({ from, to });
  }
  if (suggestions.length === 0 && dropped !== null) return { ok: false, reason: dropped };
  return { ok: true, suggestions };
}
