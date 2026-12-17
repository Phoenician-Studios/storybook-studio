// The question-only check for Story Coach (SS-77). Product plan §1 ("AI
// asks, the kid decides") and §3.3b: the coach asks one open question about
// the child's story and never writes a sentence or the plot for them. The
// Legal Workplan (§1 blockers, §2.4 SB 243; interim position SS-117) keeps it
// a coach: no name, persona, feelings or relationship, questions only.
//
// A model can be told to ask only questions, but a prompt isn't a guarantee.
// So every output passes this check before the child sees it, and one that
// fails is thrown away and asked for again (`askStoryCoach`). The check is
// strict on purpose: a good question it rejects costs one more call, a story
// sentence it lets through breaks the product's core promise.
//
// Pure and linear: no regexes over the whole text, so nothing can backtrack.

/** Why an output isn't a coach question. Fixed codes, safe to log; never the text. */
export const coachQuestionRejections = [
  "empty",
  "too_long",
  "too_short",
  "several_lines",
  "not_one_question",
  "statement",
  "quotes",
  "not_open_question",
  "suggests_story",
  "persona",
] as const;
export type CoachQuestionRejection = (typeof coachQuestionRejections)[number];

export type CoachQuestionCheck = { readonly ok: true; readonly question: string } | { readonly ok: false; readonly reason: CoachQuestionRejection };

/** Longest question we show, in characters and in words: long enough for "What does the castle smell like?", too short to carry a story. */
export const maxCoachQuestionLength = 120;
export const maxCoachQuestionWords = 14;
const minCoachQuestionWords = 3;

/** An open question starts with one of these. Yes/no questions ("Does the dragon...?") lead the child; these don't. */
const openQuestionWords: ReadonlySet<string> = new Set(["what", "who", "where", "when", "why", "how", "which", "whose"]);

/**
 * Openings that propose story events instead of asking about the child's own
 * ideas ("What if the dragon found a key?"). Each is matched on the first
 * words only.
 */
const suggestionOpenings: readonly (readonly string[])[] = [
  ["what", "if"],
  ["what", "about"],
  ["how", "about"],
  ["why", "not"],
  ["why", "don't"],
  ["why", "dont"],
  ["why", "doesn't"],
  ["why", "doesnt"],
  ["why", "won't"],
  ["why", "wont"],
  ["how", "would", "it", "be", "if"],
];

/** Words that offer the child an answer or a plot anywhere in the question. */
const suggestionWords: ReadonlySet<string> = new Set(["maybe", "perhaps", "suddenly", "imagine", "let's", "lets"]);

/**
 * First-person words: the coach has no self, no feelings and no relationship
 * with the child (SB 243, interim position SS-117). "you"/"your" are fine:
 * the question is about the child's story.
 */
const personaWords: ReadonlySet<string> = new Set(["i", "i'm", "im", "i've", "ive", "i'd", "id", "i'll", "me", "my", "mine", "myself", "we", "we're", "us", "our", "ours", "let's"]);

const quoteCharacters: ReadonlySet<string> = new Set(['"', "“", "”", "„", "«", "»", "`", "‘", "‛"]);
const sentenceEnds: ReadonlySet<string> = new Set([".", "!", "?", "…", ";", ":", "。", "！", "？"]);
const lineBreaks: ReadonlySet<string> = new Set(["\n", "\r", "\u2028", "\u2029"]);

/** Lower-case words, apostrophes folded to ' and the punctuation around each word dropped. */
function words(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(" ")) {
    let word = raw.toLowerCase().replaceAll("’", "'");
    let start = 0;
    let end = word.length;
    while (start < end && !isWordChar(word[start] ?? "")) start++;
    while (end > start && !isWordChar(word[end - 1] ?? "")) end--;
    word = word.slice(start, end);
    if (word.length > 0) out.push(word);
  }
  return out;
}

function isWordChar(ch: string): boolean {
  return ch === "'" || /^[\p{L}\p{N}]$/u.test(ch);
}

function startsWith(list: readonly string[], prefix: readonly string[]): boolean {
  return prefix.every((word, i) => list[i] === word);
}

/**
 * Check one model output. Passes only a single, short, open question about
 * the child's story: one line, one question mark at the very end, no other
 * sentence, no quoted lines, opening with what/who/where/when/why/how/which/
 * whose, no "what if" or other suggestion of events, and no first person.
 * Returns the question trimmed, with inner whitespace collapsed.
 */
export function checkCoachQuestion(output: string): CoachQuestionCheck {
  const trimmed = output.trim();
  if (trimmed.length === 0) return { ok: false, reason: "empty" };
  if (trimmed.length > maxCoachQuestionLength) return { ok: false, reason: "too_long" };
  for (const ch of trimmed) if (lineBreaks.has(ch)) return { ok: false, reason: "several_lines" };
  const question = trimmed.split(/\s+/u).join(" ");

  for (const ch of question) if (quoteCharacters.has(ch)) return { ok: false, reason: "quotes" };
  // Exactly one sentence end, and it is the question mark at the very end.
  let ends = 0;
  for (const ch of question) if (sentenceEnds.has(ch)) ends++;
  if (!question.endsWith("?")) return { ok: false, reason: "statement" };
  if (ends > 1) return { ok: false, reason: question.slice(0, -1).includes("?") ? "not_one_question" : "statement" };

  const list = words(question);
  if (list.length < minCoachQuestionWords) return { ok: false, reason: "too_short" };
  if (list.length > maxCoachQuestionWords) return { ok: false, reason: "too_long" };
  if (!openQuestionWords.has(list[0] ?? "")) return { ok: false, reason: "not_open_question" };
  if (suggestionOpenings.some((opening) => startsWith(list, opening))) return { ok: false, reason: "suggests_story" };
  if (list.some((w) => suggestionWords.has(w))) return { ok: false, reason: "suggests_story" };
  if (list.some((w) => personaWords.has(w))) return { ok: false, reason: "persona" };
  return { ok: true, question };
}
