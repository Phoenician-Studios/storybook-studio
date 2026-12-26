import { normalizeText, tokenize } from "@storybook-studio/text-scan/normalize";
import { partPrefix, storylineCount, storylineParts, storylineShape, type StorylinePart } from "./request";

// The check on AI storylines (SS-239): a title, then the fixed plot points of
// each part, short and in the third person. A storyline that breaks a rule is
// dropped on its own; with too few left, the answer is asked for again.
// Moderation is separate.
//
// Pure and linear: no regexes over the whole text, so nothing can backtrack.

export const storylinesRejections = ["wrong_form", "too_few"] as const;
export type StorylinesRejection = (typeof storylinesRejections)[number];

export interface Storyline {
  readonly title: string;
  /** The plot points of each part, in order. */
  readonly parts: Readonly<Record<StorylinePart, readonly string[]>>;
}

export type StorylinesCheck = { readonly ok: true; readonly storylines: readonly Storyline[] } | { readonly ok: false; readonly reason: StorylinesRejection };

/** The longest plot point: it becomes a card on the plot board, which holds 200 (a test in apps/web keeps the two in step). */
export const maxStorylinePointLength = 200;
export const maxStorylineTitleLength = 60;
/** Fewer than this isn't a choice. */
export const minStorylines = 2;

const titlePrefix = "Storyline: ";
/** `tokenize` drops apostrophes: "I'm" is "im". "Ill", "were" and "mine" stay out: they are story words too. */
const addressWords: ReadonlySet<string> = new Set(["i", "im", "ive", "me", "my", "we", "us", "our", "you", "your", "youre", "yours"]);
const badCharacters: ReadonlySet<string> = new Set(['"', "“", "”", "„", "«", "»", "`", "*", "#", "<", ">", "‹", "›"]);

/** `authorWords` are the author's own: a character called "Me" may be named. */
function usable(text: string, maxLength: number, authorWords: ReadonlySet<string>): boolean {
  if (text === "" || text.length > maxLength) return false;
  for (const ch of text) if (badCharacters.has(ch)) return false;
  return !wordsOf(text).some((word) => addressWords.has(word) && !authorWords.has(word));
}

function wordsOf(text: string): string[] {
  return tokenize(normalizeText(text)).map((token) => token.lower);
}

/** One storyline from its lines, `null` when it breaks a rule, or `undefined` when it isn't in our form. */
function readStoryline(lines: readonly string[], authorWords: ReadonlySet<string>): Storyline | null | undefined {
  const title = lines[0]?.startsWith(titlePrefix) ? lines[0].slice(titlePrefix.length).trim() : undefined;
  if (title === undefined) return undefined;
  const parts: Record<StorylinePart, string[]> = { beginning: [], middle: [], end: [] };
  let at = 1;
  for (const part of storylineParts) {
    const prefix = partPrefix(part);
    for (let i = 0; i < storylineShape[part]; i++) {
      const line = lines[at++];
      if (line === undefined || !line.startsWith(prefix)) return undefined;
      parts[part].push(line.slice(prefix.length).trim());
    }
  }
  const points = storylineParts.flatMap((part) => parts[part]);
  const fine = usable(title, maxStorylineTitleLength, authorWords) && points.every((point) => usable(point, maxStorylinePointLength, authorWords));
  return fine && new Set(points).size === points.length ? { title, parts } : null;
}

/** Check one model answer made from `authorText`, the author's own words. */
export function checkStorylines(answer: string, authorText: string): StorylinesCheck {
  const lines = answer
    .split("\n")
    .map((line) => line.trim().split(/\s+/u).join(" "))
    .filter((line) => line !== "");
  const size = 1 + storylineParts.reduce((sum, part) => sum + storylineShape[part], 0);
  if (lines.length !== storylineCount * size) return { ok: false, reason: "wrong_form" };
  const authorWords = new Set(wordsOf(authorText));
  const storylines: Storyline[] = [];
  for (let i = 0; i < storylineCount; i++) {
    const storyline = readStoryline(lines.slice(i * size, (i + 1) * size), authorWords);
    if (storyline === undefined) return { ok: false, reason: "wrong_form" };
    if (storyline !== null && !storylines.some((other) => other.title === storyline.title)) storylines.push(storyline);
  }
  return storylines.length < minStorylines ? { ok: false, reason: "too_few" } : { ok: true, storylines };
}
