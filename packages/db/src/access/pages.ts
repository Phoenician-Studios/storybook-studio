import { asc, eq, sql } from "drizzle-orm";
import { book, page, pageLayouts } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadBookResource, loadPageResource } from "./loaders";
import { authorizeFlagging, checkFor, flagStatements, scanStoryText, type StoryTextCheck } from "./storyText";

export interface PageView {
  readonly id: string;
  readonly bookId: string;
  readonly position: number;
  readonly layout: (typeof pageLayouts)[number];
  readonly text: string;
  readonly writerContributorId: string | null;
  readonly illustratorContributorId: string | null;
}

const viewColumns = {
  id: page.id,
  bookId: page.bookId,
  position: page.position,
  layout: page.layout,
  text: page.text,
  writerContributorId: page.writerContributorId,
  illustratorContributorId: page.illustratorContributorId,
};

const maxPageTextLength = 2000;

/** A book's pages in order. Reading the book is enough to read its pages. */
export async function listPages(ctx: AccessContext, bookId: string): Promise<PageView[]> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", resource, { type: "book", id: bookId });
  return ctx.db.select(viewColumns).from(page).where(eq(page.bookId, bookId)).orderBy(asc(page.position));
}

/** A saved page, with what the story-text filter found (SS-106). */
export type SavedPageView = PageView & { readonly textCheck: StoryTextCheck };

/**
 * Save a page's text exactly as written. The story-text filter (SS-106)
 * scans it in the same request and records flags in the same batch; the text
 * is never changed or refused because of a finding.
 */
export async function updatePageText(ctx: AccessContext, pageId: string, text: string): Promise<SavedPageView> {
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.update", resource, { type: "page", id: pageId });
  if (typeof text !== "string" || text.length > maxPageTextLength) throw new InvalidInputError("text");
  if (resource === null) throw new Error("authorize() lets a missing page through");
  await authorizeFlagging(ctx, resource.book, resource.book.bookId);

  const found = scanStoryText(text);
  const now = new Date();
  const target = { familyId: resource.book.family.familyId, bookId: resource.book.bookId, pageId, field: "page_text" } as const;
  const [rows] = await ctx.db.batch([
    ctx.db
      .update(page)
      // The text's own timestamp moves only when the words change (storyText.ts ScanBasis).
      .set({ text, textUpdatedAt: sql`CASE WHEN ${page.text} IS ${text} THEN ${page.textUpdatedAt} ELSE ${now.getTime()} END`, updatedAt: now })
      .where(eq(page.id, pageId))
      .returning(viewColumns),
    ctx.db.update(book).set({ lastEditedAt: now }).where(eq(book.id, resource.book.bookId)),
    ...flagStatements(ctx.db, target, found, now, { kind: "stored", text }),
  ]);
  const [row] = rows;
  if (!row) throw new Error("Page disappeared after authorization");
  return { ...row, textCheck: checkFor(found) };
}
