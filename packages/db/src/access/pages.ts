import { asc, eq } from "drizzle-orm";
import { book, page, pageLayouts } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadBookResource, loadPageResource } from "./loaders";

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

export async function updatePageText(ctx: AccessContext, pageId: string, text: string): Promise<PageView> {
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.update", resource, { type: "page", id: pageId });
  if (text.length > maxPageTextLength) throw new InvalidInputError("text");

  const now = new Date();
  const [row] = await ctx.db.update(page).set({ text, updatedAt: now }).where(eq(page.id, pageId)).returning(viewColumns);
  if (!row) throw new Error("Page disappeared after authorization");
  await ctx.db.update(book).set({ lastEditedAt: now }).where(eq(book.id, row.bookId));
  return row;
}
