// Text normalization and tokenizing for the local moderation checks (SS-159).
//
// No regular expression here (or anywhere in the moderation checks) can
// backtrack: every pattern is a single character class or a literal, applied
// once per character, so the work is linear in the length of the text
// (CodeQL's ReDoS finding on SS-34 is the reason). Matching is done on
// tokens with Set lookups instead of large alternations.

/** Invisible characters people use to hide a word from a filter. */
const invisible = /[­͏؜ᅟᅠ឴឵᠎​-‏‪-‮⁠-⁤⁦-⁯﻿]/gu;

/** NFKC (folds full-width and styled letters), drops invisible characters. Keeps case. */
export function normalizeText(text: string): string {
  return text.normalize("NFKC").replace(invisible, "");
}

export interface Token {
  /** As written (after `normalizeText`), case kept. */
  readonly raw: string;
  /** Lowercased, apostrophes dropped. */
  readonly lower: string;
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

/** Characters that can sit inside a word: letters, digits, apostrophes and the symbols people swap for letters. */
function isWordChar(ch: string): boolean {
  return isLetter(ch) || isDigit(ch) || ch === "'" || ch === "’" || ch === "@" || ch === "$" || ch === "!" || /\p{M}/u.test(ch);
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
    if (a < b) {
      const raw = chars.slice(a, b).join("");
      tokens.push({ raw, lower: raw.toLowerCase().replace(/['’]/gu, ""), start: offsets[a]!, end: offsets[b]! });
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
 * Word tokens for word-list matching: lowercased, with runs of single
 * letters joined ("f u c k", "s.h.i.t" → one token), so spacing a word out
 * doesn't hide it.
 */
export function wordTokens(tokens: readonly Token[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i]!;
    if (Array.from(t.lower).length === 1 && isLetter(t.lower)) {
      let j = i;
      let joined = "";
      while (j < tokens.length && Array.from(tokens[j]!.lower).length === 1 && isLetter(tokens[j]!.lower)) {
        joined += tokens[j]!.lower;
        j++;
      }
      if (j - i >= 3) {
        out.push(joined);
        i = j;
        continue;
      }
    }
    out.push(t.lower);
    i++;
  }
  return out;
}
