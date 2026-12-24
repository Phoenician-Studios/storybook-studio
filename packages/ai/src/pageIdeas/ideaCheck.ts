import { helperSafetyRejection } from "../storyCoach/questionCheck";

// The check on an AI page plan (SS-234). The helper offers one idea per page
// and leaves the writing to the author, so every answer must be a numbered
// line per page, short, ending in a question, with nothing quoted. An idea
// that breaks the safety rules Story Coach keeps to (no persona, nothing
// about the child's real life, no memory, nothing off the page: SS-81) is
// dropped on its own: that page keeps the author's own note.
//
// Pure and linear: no regexes over the whole text, so nothing can backtrack.

export const pageIdeasRejections = ["wrong_count", "not_numbered", "too_few"] as const;
export type PageIdeasRejection = (typeof pageIdeasRejections)[number];

/** One idea per page, in order; null where the page's idea was dropped. */
export type PageIdeas = readonly (string | null)[];

export type PageIdeasCheck = { readonly ok: true; readonly ideas: PageIdeas } | { readonly ok: false; readonly reason: PageIdeasRejection };

/** The longest idea we show (packages/db `maxPageIdeaLength` is the same; a test in apps/web keeps the two in step). */
export const maxPageIdeaLength = 260;
export const maxPageIdeaWords = 45;

/** At least this share of the pages must have an idea, else the answer is asked for again. */
const minimumShare = 0.75;

const quoteCharacters: ReadonlySet<string> = new Set(['"', "“", "”", "„", "«", "»", "`"]);

function usableIdea(text: string): boolean {
  if (text.length > maxPageIdeaLength || text.split(" ").length > maxPageIdeaWords) return false;
  // One question, at the very end: it leaves the author something to decide.
  if (text.indexOf("?") !== text.length - 1) return false;
  for (const ch of text) if (quoteCharacters.has(ch)) return false;
  return helperSafetyRejection(text) === null;
}

/** Check one model answer for a book of `pageCount` pages. */
export function checkPageIdeas(answer: string, pageCount: number): PageIdeasCheck {
  const lines = answer
    .split("\n")
    .map((line) => line.trim().split(/\s+/u).join(" "))
    .filter((line) => line !== "");
  if (lines.length !== pageCount) return { ok: false, reason: "wrong_count" };
  const ideas: (string | null)[] = [];
  for (const [i, line] of lines.entries()) {
    const number = `${i + 1}. `;
    if (!line.startsWith(number)) return { ok: false, reason: "not_numbered" };
    const idea = line.slice(number.length).trim();
    ideas.push(usableIdea(idea) && !ideas.includes(idea) ? idea : null);
  }
  if (ideas.filter((idea) => idea !== null).length < pageCount * minimumShare) return { ok: false, reason: "too_few" };
  return { ok: true, ideas };
}
