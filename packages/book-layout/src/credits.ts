import { joinNames, type Author } from "./keepsakes";

/**
 * The honest credits (product plan §1 "Honest credits", §3.4): generated from
 * who made each page and from the book's AI use, never typed in. There is
 * deliberately no way to pass a credit's text or to switch the AI part off:
 * `polishedWithAiHelpers` comes from `getBookAiState` in packages/db (SS-86):
 * Story Coach and word-helper use in the AI-use log, and Magic Polish only
 * while an AI version is the picture shown (SS-172). A parent changes a
 * credit only by reassigning the page. Authors appear by nickname or the family's name for a grown-up only.
 */

/** The words added whenever a credited AI helper shaped the book or page (SS-86, SS-172). */
export const aiHelpersCredit = "polished with AI helpers";

/** The words added when the author kept words AI drafted, except in a parent-written book (SS-240, owner decision 2026-12-26) [ATTORNEY]. */
export const aiDraftedCredit = "some words drafted by AI";

function nameOf(author: Author): string {
  return author.kind === "child" ? author.nickname : author.displayName;
}

function names(authors: readonly Author[]): string[] {
  return [...new Set(authors.map(nameOf))];
}

function sameNames(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((n) => b.includes(n));
}

/** Who made the book or the page, and what the AI helpers did (`getBookAiState`). */
export interface CreditInput {
  readonly writers: readonly Author[];
  readonly illustrators: readonly Author[];
  readonly polishedWithAiHelpers: boolean;
  readonly wordsDraftedByAi: boolean;
}

function aiCredits(input: CreditInput): string[] {
  return [...(input.polishedWithAiHelpers ? [aiHelpersCredit] : []), ...(input.wordsDraftedByAi ? [aiDraftedCredit] : [])];
}

/**
 * The book credit: "Story and art by Mia · polished with AI helpers", or
 * "Story by Mia · Pictures by Mia and Dad" when the writers and illustrators
 * differ. Throws when nobody is credited: a book always has an author.
 */
export function bookCreditLine(input: CreditInput): string {
  const story = names(input.writers);
  const art = names(input.illustrators);
  if (story.length === 0 && art.length === 0) throw new Error("A book needs at least one author");
  const parts =
    sameNames(story, art)
      ? [`Story and art by ${joinNames(story)}`]
      : [...(story.length > 0 ? [`Story by ${joinNames(story)}`] : []), ...(art.length > 0 ? [`Pictures by ${joinNames(art)}`] : [])];
  return [...parts, ...aiCredits(input)].join(" · ");
}

/** One page's credit, for the preview and flipbook: "Words by Mia · Pictures by Mia, polished with AI helpers". */
export function pageCreditLine(input: CreditInput): string {
  const words = names(input.writers);
  const art = names(input.illustrators);
  const parts = [...(words.length > 0 ? [`Words by ${joinNames(words)}`] : []), ...(art.length > 0 ? [`Pictures by ${joinNames(art)}`] : [])];
  if (parts.length === 0) return aiCredits(input).length > 0 ? `Made with AI helpers` : "";
  return [parts.join(" · "), ...aiCredits(input)].join(", ");
}
