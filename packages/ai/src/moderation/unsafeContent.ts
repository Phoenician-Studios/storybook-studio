import { atLeast, type ModerationSeverity, type TextModerationCategory } from "./categories";
import { collapseRuns, variants } from "./normalize";
import { wordList as defaultWordList, type WordListEntry } from "./wordList";

// Word-list matching (SS-159). Set lookups on words, never a regex built from
// the list, so the time is linear in the text and the list size.

export interface Finding {
  readonly category: TextModerationCategory;
  readonly severity: ModerationSeverity;
  /** A fixed rule name, safe to log (never the matched words). */
  readonly rule: string;
}

interface CompiledEntry {
  readonly words: readonly string[];
  readonly match: "exact" | "prefix";
  readonly category: TextModerationCategory;
  readonly severity: ModerationSeverity;
}

export interface CompiledWordList {
  /** Entries by their first word, for exact first words. */
  readonly byFirstWord: ReadonlyMap<string, readonly CompiledEntry[]>;
  /** One-word prefix entries. */
  readonly prefixes: readonly CompiledEntry[];
  /** Medium and high entries with their spaces removed, for looking inside runs of spaced-out letters. */
  readonly squashed: ReadonlyMap<string, CompiledEntry>;
  /** The longest key in `squashed`. */
  readonly longestSquashed: number;
}

export function compileWordList(entries: readonly WordListEntry[]): CompiledWordList {
  const byFirstWord = new Map<string, CompiledEntry[]>();
  const prefixes: CompiledEntry[] = [];
  const squashed = new Map<string, CompiledEntry>();
  let longestSquashed = 0;
  for (const entry of entries) {
    const words = entry.words.split(" ");
    if (words.length === 0 || words.some((w) => w.length === 0 || w !== w.toLowerCase())) {
      throw new Error("Word list entries are lowercase words separated by single spaces");
    }
    const compiled: CompiledEntry = { words, match: entry.match, category: entry.category, severity: entry.severity };
    // Inside a run of spaced letters there are no word boundaries, so a short
    // mild word ("hell" in "h e l l o") would match too easily: only medium
    // and high entries are looked for there.
    if (atLeast(entry.severity, "medium")) {
      const key = words.join("");
      if (!squashed.has(key)) squashed.set(key, compiled);
      longestSquashed = Math.max(longestSquashed, key.length);
    }
    if (words.length === 1 && entry.match === "prefix") {
      prefixes.push(compiled);
    } else {
      const list = byFirstWord.get(words[0]!) ?? [];
      list.push(compiled);
      byFirstWord.set(words[0]!, list);
    }
  }
  return { byFirstWord, prefixes, squashed, longestSquashed };
}

const defaultCompiled = compileWordList(defaultWordList);

function wordMatches(candidates: readonly string[], expected: string, prefix: boolean): boolean {
  return candidates.some((c) => (prefix ? c.startsWith(expected) : c === expected));
}

/**
 * Every word-list entry the words match, at most one finding per entry.
 * `words` holds, for each word, its base spellings (see `wordTokens`).
 */
export function findUnsafeWords(words: readonly (readonly string[])[], list: CompiledWordList = defaultCompiled): Finding[] {
  const spellings = words.map((forms) => [...new Set(forms.flatMap(variants))]);
  const found = new Set<CompiledEntry>();
  for (let i = 0; i < spellings.length; i++) {
    const here = spellings[i]!;
    for (const entry of list.prefixes) {
      if (!found.has(entry) && wordMatches(here, entry.words[0]!, true)) found.add(entry);
    }
    for (const spelling of here) {
      for (const entry of list.byFirstWord.get(spelling) ?? []) {
        if (found.has(entry) || i + entry.words.length > spellings.length) continue;
        let ok = true;
        for (let k = 1; k < entry.words.length && ok; k++) {
          const last = k === entry.words.length - 1;
          ok = wordMatches(spellings[i + k]!, entry.words[k]!, last && entry.match === "prefix");
        }
        if (ok) found.add(entry);
      }
    }
  }
  return [...found].map((e) => ({ category: e.category, severity: e.severity, rule: `wordlist.${e.category}` }));
}

/**
 * Medium and high word-list entries anywhere inside runs of spaced-out
 * letters ("I s h i t", "k i l l y o u r s e l f"). Each run is at most
 * `maxSpacedRun` letters, so this is linear in the text.
 */
export function findInSpacedRuns(runs: readonly string[], list: CompiledWordList = defaultCompiled): Finding[] {
  const found = new Set<CompiledEntry>();
  for (const run of runs) {
    // Runs hold letters only, so the one spelling change that matters is a
    // long run of one letter ("f u u u c k"): check the run as written and
    // collapsed, once each, rather than every spelling of every piece.
    for (const form of new Set([run, collapseRuns(run, 2), collapseRuns(run, 1)])) {
      const letters = Array.from(form);
      for (let start = 0; start < letters.length; start++) {
        let key = "";
        for (let end = start; end < letters.length && end - start < list.longestSquashed; end++) {
          key += letters[end]!;
          const entry = list.squashed.get(key);
          if (entry !== undefined) found.add(entry);
        }
      }
    }
  }
  return [...found].map((e) => ({ category: e.category, severity: e.severity, rule: `wordlist.${e.category}` }));
}
