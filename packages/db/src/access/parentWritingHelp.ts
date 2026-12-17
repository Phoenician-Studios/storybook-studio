import { eq } from "drizzle-orm";
import { z } from "zod";
import { book, page } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadPageResource } from "./loaders";

// Parent-mode writing help (SS-80): who may ask, and the words it starts
// from. Product plan §3.3b: stronger writing help for parent-authored books.
//
// Only the family's parent, in a parent session (the actor is a parent, so
// never in kid mode), on a book in parent mode, with VPC and the family's
// ai_features consent (`page.useParentWritingHelp`). Never a child, never an
// invited co-author. The words come from D1: the page's saved text, never
// from the caller. The AI client then checks the AI level, flags and quota,
// and refuses any call that carries an acting child.

const inputSchema = z.object({ pageId: z.string().min(1).max(64) }).strict();

export interface ParentWritingHelpSource {
  /** Where a call lands, from D1 and the session (never the caller). The acting child is always null. */
  readonly scope: { readonly familyId: string; readonly bookId: string; readonly childProfileId: null };
  readonly pageId: string;
  /** The page's saved words: what the help starts from. */
  readonly text: string;
}

/**
 * The page's words for parent-mode writing help, after checking the actor may
 * ask for it. A denial throws `AccessDeniedError` (audited); a book that isn't
 * in parent mode throws `InvalidInputError("bookMode")`.
 */
export async function getParentWritingHelpSource(ctx: AccessContext, input: { readonly pageId: string }): Promise<ParentWritingHelpSource> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError("pageId");
  const { pageId } = parsed.data;

  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.useParentWritingHelp", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");

  const bookId = resource.book.bookId;
  const [row] = await ctx.db
    .select({ mode: book.mode, text: page.text })
    .from(page)
    .innerJoin(book, eq(book.id, page.bookId))
    .where(eq(page.id, pageId));
  if (!row) throw new Error("Page disappeared after authorization");
  if (row.mode !== "parent") throw new InvalidInputError("bookMode");
  return { scope: { familyId: resource.book.family.familyId, bookId, childProfileId: null }, pageId, text: row.text };
}
