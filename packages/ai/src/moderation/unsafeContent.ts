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

/** Common English words of one to three letters. A short piece that isn't one is a fragment of a split word. */
const shortWords = new Set(
  (
    "a i am an as at be by do go he hi if in is it me my no of oh ok on or so to up us we yo " +
    "ace act add ago aid aim air all and ant any ape arm art ask ate awe axe bad bag ban bat bay bed bee bet big bin bit bow box boy bud bug bun bus but buy bye " +
    "can cap car cat cow cry cub cup cut dad day den did dig dim dip dog dot dry due dug ear eat egg elf elk end eye fan far fat fed few fig fin fit fix fly fog " +
    "for fox fun fur gap gas get got gum gut guy had ham has hat hay hen her hey hid him hip his hit hog hop hot how hug hum hut ice icy ill ink its jam jar jaw " +
    "jet job jog joy key kid kin kit lab lad lap law lay led leg let lid lie lip lit log lot low mad man map mat may men met mix mob mom mop mud mug mum nap net " +
    "new nod nor not now nut oak oar odd off oil old one our out owl own pad pal pan paw pay pea peg pen pet pie pig pin pit pod pop pot pub pup put rag ram ran " +
    "rat raw ray red rib rid rim rip rob rod rot row rub rug run sad sag sat saw say sea see set sew she shy sip sir sit six ski sky sly sob sod son sow soy spa " +
    "spy sum sun tab tag tan tap tar tea ten the tie tin tip toe ton too top toy try tub tug two use van vet via wag war was wax way web wed wet who why wig " +
    "win wit won woo wow yak yam yes yet you zap zip zoo"
  ).split(" "),
);

function isFragment(word: string): boolean {
  const n = Array.from(word).length;
  return n >= 1 && n <= 3 && !shortWords.has(word);
}

/**
 * Medium and high entries written as two or three pieces ("fu ck", "sh it",
 * "bit ch"). Pieces are joined only when at least one is a fragment, not a
 * real short word, so "pen is" stays two words.
 */
export function findSplitWords(words: readonly (readonly string[])[], list: CompiledWordList = defaultCompiled): Finding[] {
  const found = new Set<CompiledEntry>();
  const lower = words.map((forms) => forms[0] ?? "");
  for (let i = 0; i + 1 < lower.length; i++) {
    for (let n = 2; n <= 3 && i + n <= lower.length; n++) {
      const parts = lower.slice(i, i + n);
      if (!parts.some(isFragment)) continue;
      for (const v of variants(parts.join(""))) {
        const entry = list.squashed.get(v);
        if (entry !== undefined) found.add(entry);
        for (const p of list.prefixes) {
          if (atLeast(p.severity, "medium") && v.startsWith(p.words[0]!)) found.add(p);
        }
      }
    }
  }
  return [...found].map((e) => ({ category: e.category, severity: e.severity, rule: `wordlist.${e.category}` }));
}
