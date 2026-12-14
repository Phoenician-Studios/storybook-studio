import { joinNames, type Author } from "./keepsakes";

/**
 * The honest credits (product plan §1 "Honest credits", §3.4): generated from
 * who made each page and from the book's AI-use log, never typed in. There is
 * deliberately no way to pass a credit's text or to switch the AI part off:
 * `polishedWithAiHelpers` comes from the AI-use log (`getBookAiState` in
 * packages/db, SS-86), and a parent changes a credit only by reassigning the
 * page. Authors appear by nickname or the family's name for a grown-up only.
 */

/** The words added whenever the AI-use log shows a helper was used (SS-86). */
export const aiHelpersCredit = "polished with AI helpers";

function nameOf(author: Author): string {
  return author.kind === "child" ? author.nickname : author.displayName;
}

function names(authors: readonly Author[]): string[] {
  return [...new Set(authors.map(nameOf))];
}

function sameNames(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((n) => b.includes(n));
}

/** Who made the book or the page, and whether the AI-use log has a credited helper on it. */
export interface CreditInput {
  readonly writers: readonly Author[];
  readonly illustrators: readonly Author[];
  readonly polishedWithAiHelpers: boolean;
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
  if (input.polishedWithAiHelpers) parts.push(aiHelpersCredit);
  return parts.join(" · ");
}

/** One page's credit, for the preview and flipbook: "Words by Mia · Pictures by Mia, polished with AI helpers". */
export function pageCreditLine(input: CreditInput): string {
  const words = names(input.writers);
  const art = names(input.illustrators);
  const parts = [...(words.length > 0 ? [`Words by ${joinNames(words)}`] : []), ...(art.length > 0 ? [`Pictures by ${joinNames(art)}`] : [])];
  if (parts.length === 0) return input.polishedWithAiHelpers ? `Made with AI helpers` : "";
  const line = parts.join(" · ");
  return input.polishedWithAiHelpers ? `${line}, ${aiHelpersCredit}` : line;
}
