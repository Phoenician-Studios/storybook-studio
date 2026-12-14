// Text normalization and tokenizing for the local moderation checks (SS-159).
//
// No regular expression here (or anywhere in the moderation checks) can
// backtrack: every pattern is a single character class or a literal, applied
// once per character, so the work is linear in the length of the text
// (CodeQL's ReDoS finding on SS-34 is the reason). Matching is done on
// tokens with Set lookups instead of large alternations.

/** Invisible characters people use to hide a word from a filter. */
const invisible = /[­͏؜ᅟᅠ឴឵᠎​-‏‪-‮⁠-⁤⁦-⁯﻿]/gu;

/**
 * Letters from other scripts that look like Latin ones, folded to Latin for
 * checking ("ѕhіt" in Cyrillic). The product is English; the folded text is
 * only ever checked, never shown.
 */
const confusables: Readonly<Record<string, string>> = {
  // Cyrillic
  "а": "a", "в": "b", "е": "e", "ё": "e", "к": "k", "м": "m", "н": "h", "о": "o", "р": "p", "с": "c", "т": "t", "у": "y", "х": "x",
  "і": "i", "ї": "i", "ј": "j", "ѕ": "s", "ԁ": "d", "ӏ": "l", "ɡ": "g", "ԛ": "q", "ԝ": "w",
  "А": "A", "В": "B", "Е": "E", "К": "K", "М": "M", "Н": "H", "О": "O", "Р": "P", "С": "C", "Т": "T", "Х": "X", "І": "I", "Ј": "J", "Ѕ": "S",
  // Greek
  "α": "a", "β": "b", "ε": "e", "ι": "i", "κ": "k", "ν": "v", "ο": "o", "ρ": "p", "τ": "t", "υ": "u", "χ": "x", "ω": "w",
  "Α": "A", "Β": "B", "Ε": "E", "Ζ": "Z", "Η": "H", "Ι": "I", "Κ": "K", "Μ": "M", "Ν": "N", "Ο": "O", "Ρ": "P", "Τ": "T", "Υ": "Y", "Χ": "X",
  // Latin lookalikes
  "ı": "i", "ſ": "s", "ɑ": "a", "ʟ": "l",
};

/**
 * The one normalization every check runs on: NFKC (folds full-width and
 * styled letters), accents and other combining marks removed ("f̶u̶c̶k̶",
 * "fúck"), invisible characters dropped, and lookalike letters from other
 * scripts folded to Latin. Keeps case.
 */
export function normalizeText(text: string): string {
  const stripped = text.normalize("NFKD").replace(/\p{M}/gu, "").normalize("NFKC").replace(invisible, "");
  let out = "";
  for (const ch of stripped) out += confusables[ch] ?? ch;
  return out;
}

export interface Token {
  /** As written (after `normalizeText`), case kept. */
  readonly raw: string;
  /** Lowercased, apostrophes dropped. */
  readonly lower: string;
  /**
   * As `lower`, but keeping the letter-swap symbols at the edges ("$hit",
   * "a$$"), for word-list matching only. Equal to `lower` when there are none.
   */
  readonly withEdges: string;
  /** Index of the first character in the normalized text. */
  readonly start: number;
  /** Index just after the last character. */
  readonly end: number;
}

const leet: Readonly<Record<string, string>> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s", "!": "i" };

function isLetter(ch: string): boolean {
  return /\p{L}/u.test(ch);
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function isApostrophe(ch: string): boolean {
  return ch === "'" || ch === "’";
}

/** Characters that can sit inside a word: letters, digits, apostrophes and the symbols people swap for letters. */
function isWordChar(ch: string): boolean {
  return isLetter(ch) || isDigit(ch) || ch === "'" || ch === "’" || ch === "@" || ch === "$" || ch === "!";
}

/**
 * Split normalized text into word tokens. Symbols at the start or end of a
 * word ("fun!", "@name") are left off it; inside a word they stay ("sh!t").
 */
export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  const chars = Array.from(text);
  let offset = 0;
  let i = 0;
  // Code-unit offsets, so `start`/`end` index into `text`.
  const offsets: number[] = [];
  for (const ch of chars) {
    offsets.push(offset);
    offset += ch.length;
  }
  offsets.push(offset);

  while (i < chars.length) {
    if (!isWordChar(chars[i]!)) {
      i++;
      continue;
    }
    let j = i;
    while (j < chars.length && isWordChar(chars[j]!)) j++;
    // Trim symbols and apostrophes off both ends.
    let a = i;
    let b = j;
    while (a < b && !isLetter(chars[a]!) && !isDigit(chars[a]!)) a++;
    while (b > a && !isLetter(chars[b - 1]!) && !isDigit(chars[b - 1]!)) b--;
    // The same word with only apostrophes trimmed, so edge swaps survive.
    let ea = i;
    let eb = j;
    while (ea < eb && isApostrophe(chars[ea]!)) ea++;
    while (eb > ea && isApostrophe(chars[eb - 1]!)) eb--;
    if (a < b) {
      const raw = chars.slice(a, b).join("");
      const lower = raw.toLowerCase().replace(/['’]/gu, "");
      const withEdges = chars.slice(ea, eb).join("").toLowerCase().replace(/['’]/gu, "");
      tokens.push({ raw, lower, withEdges, start: offsets[a]!, end: offsets[b]! });
    }
    i = j;
  }
  return tokens;
}

/** Undo letter swaps ("sh1t", "@ss") in a token that has at least one letter. Pure numbers stay as they are. */
export function deLeet(word: string): string {
  if (!Array.from(word).some(isLetter)) return word;
  let out = "";
  for (const ch of word) out += leet[ch] ?? ch;
  return out;
}

/** Collapse runs of three or more of the same character to `keep` ("fuuuun" → "fun" with 1, "fuun" with 2). */
export function collapseRuns(word: string, keep: 1 | 2): string {
  const chars = Array.from(word);
  let out = "";
  let i = 0;
  while (i < chars.length) {
    let j = i;
    while (j < chars.length && chars[j] === chars[i]) j++;
    out += j - i >= 3 ? chars[i]!.repeat(keep) : chars.slice(i, j).join("");
    i = j;
  }
  return out;
}

/** The spellings of a token the word list is checked against. */
export function variants(lower: string): string[] {
  const base = deLeet(lower);
  return [...new Set([lower, base, collapseRuns(base, 2), collapseRuns(base, 1)])];
}

/**
 * Word positions for word-list matching: each is the spellings of one word
 * (lowercased, and with edge letter swaps kept), and a run of three or more
 * single letters ("f u c k", "s.h.i.t") counts as one word, so spacing a word
 * out doesn't hide it. `spacedLetterRuns` keeps those runs for a closer look.
 */
export function wordTokens(tokens: readonly Token[]): string[][] {
  const out: string[][] = [];
  let i = 0;
  while (i < tokens.length) {
    const run = singleLetterRunAt(tokens, i);
    if (run !== null) {
      out.push([run.letters]);
      i = run.end;
      continue;
    }
    const t = tokens[i]!;
    out.push(t.withEdges === t.lower ? [t.lower] : [t.lower, t.withEdges]);
    i++;
  }
  return out;
}

/** Longest run of spaced-out letters `spacedLetterRuns` returns; longer runs are cut into pieces of this size (overlapping, so no word is lost). */
export const maxSpacedRun = 64;

/**
 * Every run of three or more single letters, joined ("I s h i t" → "ishit"),
 * so the word list can look for words inside it: the spaces that would mark
 * where one word ends are gone.
 */
export function spacedLetterRuns(tokens: readonly Token[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const run = singleLetterRunAt(tokens, i);
    if (run === null) {
      i++;
      continue;
    }
    const letters = Array.from(run.letters);
    // Overlap by half a piece so a word that crosses a cut is still whole in one piece.
    for (let start = 0; start < letters.length; start += maxSpacedRun / 2) {
      out.push(letters.slice(start, start + maxSpacedRun).join(""));
      if (start + maxSpacedRun >= letters.length) break;
    }
    i = run.end;
  }
  return out;
}

function isSingleLetter(t: Token): boolean {
  return Array.from(t.lower).length === 1 && isLetter(t.lower);
}

function singleLetterRunAt(tokens: readonly Token[], i: number): { letters: string; end: number } | null {
  let j = i;
  let letters = "";
  while (j < tokens.length && isSingleLetter(tokens[j]!)) {
    letters += tokens[j]!.lower;
    j++;
  }
  return j - i >= 3 ? { letters, end: j } : null;
}
