import { maxWritingSuggestions } from "./request";

// The per-passage check for parent-mode writing help (SS-80). Product plan
// §1 ("no 'generate a book from a prompt'") and §3.3b ("still without
// one-click full books"): the help works on one page or a passage of it.
// A prompt isn't a guarantee, so every output passes this check before the
// parent sees it, and one that fails is thrown away and asked for again.
// The bounds keep any one answer far too small to be a book: a few short
// items, each tied in length to the passage it is about.
//
// Pure and linear: no regexes over the whole text, so nothing can backtrack.

export const writingSuggestionRejections = ["empty", "too_many", "too_long", "not_a_list", "pages"] as const;
export type WritingSuggestionRejection = (typeof writingSuggestionRejections)[number];

export type WritingSuggestionCheck =
  | { readonly ok: true; readonly suggestions: readonly string[] }
  | { readonly ok: false; readonly reason: WritingSuggestionRejection };

/** The longest suggestion we show: a short note, or one edited passage not much longer than the parent's own. */
export function maxSuggestionLength(passageLength: number): number {
  return Math.min(600, Math.max(240, Math.ceil(passageLength * 1.5)));
}

/** The whole answer, at most: three suggestions of the longest length. */
export function maxAnswerLength(passageLength: number): number {
  return maxSuggestionLength(passageLength) * maxWritingSuggestions + 20;
}

const pageWords: ReadonlySet<string> = new Set(["page", "pages", "chapter", "chapters"]);

/** True when the text names a page or chapter by number ("Page 2", "chapter three"): a sign of a multi-page story. */
export function namesPages(text: string): boolean {
  const words = text.toLowerCase().split(/\s+/);
  for (let i = 0; i < words.length - 1; i++) {
    const word = (words[i] ?? "").replace(/[^a-z]/g, "");
    if (!pageWords.has(word)) continue;
    const next = (words[i + 1] ?? "").replace(/[^a-z0-9]/g, "");
    if (next.length > 0 && (/^\d+$/.test(next) || ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"].includes(next))) return true;
  }
  return false;
}

/** Check one model answer against the parent's `passage`. Returns the suggestions to show, trimmed and without their bullets. */
export function checkWritingSuggestions(answer: string, passage: string): WritingSuggestionCheck {
  const text = answer.trim();
  if (text.length === 0) return { ok: false, reason: "empty" };
  if (text.length > maxAnswerLength(passage.length)) return { ok: false, reason: "too_long" };

  const lines = text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
  const suggestions: string[] = [];
  for (const line of lines) {
    if (line === "-") return { ok: false, reason: "empty" };
    if (!line.startsWith("- ")) return { ok: false, reason: "not_a_list" };
    const item = line.slice(2).trim();
    if (item.length === 0) return { ok: false, reason: "empty" };
    suggestions.push(item);
  }
  if (suggestions.length === 0) return { ok: false, reason: "empty" };
  if (suggestions.length > maxWritingSuggestions) return { ok: false, reason: "too_many" };
  const maxLength = maxSuggestionLength(passage.length);
  if (suggestions.some((s) => s.length > maxLength)) return { ok: false, reason: "too_long" };
  if (suggestions.some(namesPages)) return { ok: false, reason: "pages" };
  return { ok: true, suggestions };
}
