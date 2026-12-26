import { bookCreditLine, type Author } from "@storybook-studio/book-layout";
import { asc, eq, or } from "drizzle-orm";
import { childProfile, contributor, page } from "../schema";
import { loadBookAiState } from "./aiVersions";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import type { Database } from "./db";
import { loadBookResource } from "./loaders";

// Book credits (SS-92, product plan §1 "Honest credits", §3.4): generated on
// every read from who is credited on each page (SS-88), never stored and
// never typed in. A parent changes them only by reassigning pages. Someone on
// the book who made no page isn't credited.

/** No display name is stored for grown-ups, and the account name may hold a real surname: never show it. */
export const grownUpAuthorName = "A grown-up";

export interface CreditedAuthors {
  /** Who wrote at least one page, in order of their first page. */
  readonly writers: readonly Author[];
  /** Who drew at least one page whose picture is still theirs (not one AI made, SS-237), in order of their first page. */
  readonly illustrators: readonly Author[];
  /** Everyone credited on a page once, in order of their first page. */
  readonly authors: readonly Author[];
}

/**
 * The book's authors from its page credits. Internal: callers authorize first
 * (`getBookCredits` as `book.read`, the print job as `printJob.render`).
 * Children appear by nickname and age band only; grown-ups as "A grown-up".
 */
export async function creditedAuthors(db: Database, bookId: string): Promise<CreditedAuthors> {
  const rows = await db
    .select({
      position: page.position,
      writer: page.writerContributorId,
      illustrator: page.illustratorContributorId,
      contributorId: contributor.id,
      childProfileId: contributor.childProfileId,
      parentUserId: contributor.parentUserId,
      nickname: childProfile.nickname,
      ageBand: childProfile.ageBand,
    })
    .from(page)
    .innerJoin(contributor, or(eq(contributor.id, page.writerContributorId), eq(contributor.id, page.illustratorContributorId)))
    .leftJoin(childProfile, eq(childProfile.id, contributor.childProfileId))
    .where(eq(page.bookId, bookId))
    .orderBy(asc(page.position));

  const { pages: states } = await loadBookAiState(db, bookId);
  const aiMade = new Set(states.filter((s) => s.aiMadePicture).map((s) => s.position));

  const people = new Map<string, Author>();
  const writers = new Map<string, Author>();
  const illustrators = new Map<string, Author>();
  const everyone = new Map<string, Author>();
  // Per page, the writer before the illustrator, so "Story by" lists in reading order.
  const sorted = [...rows].sort((a, b) => a.position - b.position || rank(a) - rank(b));
  for (const r of sorted) {
    const key = r.childProfileId !== null ? `child:${r.childProfileId}` : r.parentUserId !== null ? `parent:${r.parentUserId}` : null;
    if (key === null) continue;
    let author = people.get(key);
    if (author === undefined) {
      if (r.childProfileId !== null) {
        if (r.nickname === null || r.ageBand === null) continue;
        author = { kind: "child", nickname: r.nickname, ageBand: r.ageBand };
      } else {
        author = { kind: "grown_up", displayName: grownUpAuthorName };
      }
      people.set(key, author);
    }
    if (r.writer === r.contributorId && !writers.has(key)) writers.set(key, author);
    if (r.illustrator === r.contributorId && !aiMade.has(r.position) && !illustrators.has(key)) illustrators.set(key, author);
    if (!everyone.has(key)) everyone.set(key, author);
  }
  return { writers: [...writers.values()], illustrators: [...illustrators.values()], authors: [...everyone.values()] };

  function rank(r: { writer: string | null; contributorId: string }): number {
    return r.writer === r.contributorId ? 0 : 1;
  }
}

export interface BookCreditsView extends CreditedAuthors {
  /** A credited AI helper shaped the book (`getBookAiState`): the credit then says so. */
  readonly polishedWithAiHelpers: boolean;
  /** AI drafted words the author kept (SS-240): the credit then says so. */
  readonly wordsDraftedByAi: boolean;
  /** AI made a picture the book shows (SS-237): the credit then names an AI helper for pictures. */
  readonly aiMadePictures: boolean;
  /** "Story and art by Mia · polished with AI helpers"; null while no page is credited yet. */
  readonly line: string | null;
}

/**
 * The book's credits as the cover, the title pages and the preview show them
 * (`book.read`): generated from page credits and the AI-use log on every
 * call. There is no way to write them: to change a credit, reassign the page
 * (`reassignPageCredit`).
 */
export async function getBookCredits(ctx: AccessContext, bookId: string): Promise<BookCreditsView> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", resource, { type: "book", id: bookId });
  return loadBookCredits(ctx.db, bookId);
}

/** The read itself, for a caller that has authorized it (`getBookCredits`, the shared copy of SS-103). Internal, not exported from the package. */
export async function loadBookCredits(db: Database, bookId: string): Promise<BookCreditsView> {
  const [credited, ai] = await Promise.all([creditedAuthors(db, bookId), loadBookAiState(db, bookId)]);
  const line =
    credited.writers.length + credited.illustrators.length === 0
      ? null
      : bookCreditLine({ writers: credited.writers, illustrators: credited.illustrators, polishedWithAiHelpers: ai.polishedWithAiHelpers, wordsDraftedByAi: ai.wordsDraftedByAi, aiMadePictures: ai.aiMadePictures });
  return { ...credited, polishedWithAiHelpers: ai.polishedWithAiHelpers, wordsDraftedByAi: ai.wordsDraftedByAi, aiMadePictures: ai.aiMadePictures, line };
}
