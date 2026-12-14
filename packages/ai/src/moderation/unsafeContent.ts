import type { ModerationSeverity, TextModerationCategory } from "./categories";
import { variants } from "./normalize";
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
}

export function compileWordList(entries: readonly WordListEntry[]): CompiledWordList {
  const byFirstWord = new Map<string, CompiledEntry[]>();
  const prefixes: CompiledEntry[] = [];
  for (const entry of entries) {
    const words = entry.words.split(" ");
    if (words.length === 0 || words.some((w) => w.length === 0 || w !== w.toLowerCase())) {
      throw new Error("Word list entries are lowercase words separated by single spaces");
    }
    const compiled: CompiledEntry = { words, match: entry.match, category: entry.category, severity: entry.severity };
    if (words.length === 1 && entry.match === "prefix") {
      prefixes.push(compiled);
    } else {
      const list = byFirstWord.get(words[0]!) ?? [];
      list.push(compiled);
      byFirstWord.set(words[0]!, list);
    }
  }
  return { byFirstWord, prefixes };
}

const defaultCompiled = compileWordList(defaultWordList);

function wordMatches(candidates: readonly string[], expected: string, prefix: boolean): boolean {
  return candidates.some((c) => (prefix ? c.startsWith(expected) : c === expected));
}

/** Every word-list entry the words match, at most one finding per entry. */
export function findUnsafeWords(words: readonly string[], list: CompiledWordList = defaultCompiled): Finding[] {
  const spellings = words.map(variants);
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
