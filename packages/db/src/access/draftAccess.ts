import { and, desc, eq, gte, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { aiUseLog, book, page } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadPageResource } from "./loaders";
import { getParentWritingHelpSource } from "./parentWritingHelp";

// Who may ask AI to draft a page's words (SS-235, SS-238, SS-240). Two rules,
// by the kind of book:
//
//   - a parent-written book: the family's parent only, in a parent session
//     (`page.useParentWritingHelp`). Never a child or a co-author.
//   - a child's book or a family book (owner decision 2026-12-26, SS-240):
//     whoever may write that page (`page.write`: a child needs the writer or
//     editor role) and may use AI on it (`aiAccess.read`).
//
// Both need VPC and the family's ai_features consent. The AI level (Full) is
// checked after this, by the caller and again by the AI client.
// Internal: not exported from the package.

const inputSchema = z.object({ pageId: z.string().min(1).max(64) }).strict();

export interface DraftAccess {
  /** Where a call lands, from D1 and the session (never the caller). */
  readonly scope: { readonly familyId: string; readonly bookId: string; readonly childProfileId: string | null };
  readonly pageId: string;
  /** The words saved on the page. */
  readonly text: string;
  /** A parent-written book: its plan is the parent's, and so are the words. */
  readonly parentMode: boolean;
}

/** Check the actor may have AI draft `pageId`. A denial throws `AccessDeniedError` (audited). */
export async function authorizeDraft(ctx: AccessContext, input: { readonly pageId: string }): Promise<DraftAccess> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError("pageId");
  const { pageId } = parsed.data;
  const [row] = await ctx.db.select({ mode: book.mode, text: page.text }).from(page).innerJoin(book, eq(book.id, page.bookId)).where(eq(page.id, pageId));
  if (row?.mode === "parent") return { ...(await getParentWritingHelpSource(ctx, { pageId })), parentMode: true };

  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "aiAccess.read", resource, { type: "page", id: pageId });
  await authorize(ctx, "page.write", resource, { type: "page", id: pageId });
  if (resource === null || row === undefined) throw new Error("authorize() lets a missing page through");
  const childProfileId = ctx.actor.kind === "child" ? ctx.actor.childProfileId : null;
  return { scope: { familyId: resource.book.family.familyId, bookId: resource.book.bookId, childProfileId }, pageId, text: row.text, parentMode: false };
}

/** How long after a draft its words can still be put in the book: an author may read them through and come back. */
export const draftKeepWindowMs = 24 * 60 * 60 * 1000;

/**
 * Log that the author keeps drafted words on the page (`draft_kept`), before
 * they are saved. Only after a draft: a `page_draft` call on this page, or a
 * `story_draft` call for the book, within `draftKeepWindowMs`; otherwise
 * `InvalidInputError("draft")`. The provider and model are that call's, never
 * the caller's. Callers authorize first (`authorizeDraft`). Gives the row's ID.
 */
export async function logDraftKept(ctx: AccessContext, input: { readonly scope: DraftAccess["scope"]; readonly pageId: string; readonly made: "page_draft" | "story_draft" }): Promise<string> {
  const { scope, pageId, made } = input;
  const now = new Date();
  const [call] = await ctx.db
    .select({ provider: aiUseLog.provider, model: aiUseLog.model })
    .from(aiUseLog)
    .where(
      and(
        eq(aiUseLog.bookId, scope.bookId),
        eq(aiUseLog.feature, made),
        gte(aiUseLog.occurredAt, new Date(now.getTime() - draftKeepWindowMs)),
        ...(made === "page_draft" ? [eq(aiUseLog.pageId, pageId)] : []),
      ),
    )
    .orderBy(desc(aiUseLog.occurredAt))
    .limit(1);
  if (call === undefined) throw new InvalidInputError("draft");
  const id = crypto.randomUUID();
  await ctx.db.insert(aiUseLog).values({
    id,
    familyId: scope.familyId,
    bookId: scope.bookId,
    pageId,
    actorType: scope.childProfileId === null ? "parent" : "child",
    childProfileId: scope.childProfileId,
    feature: "draft_kept",
    ...call,
    occurredAt: now,
  });
  return id;
}

/**
 * SQL on an `ai_use_log` row: a kept draft whose words the author has since
 * undone (SS-248). The label and the credit leave it out; the row stays, as
 * the log of what happened.
 */
export const draftUndone: SQL = sql`(${aiUseLog.feature} = 'draft_kept' AND EXISTS (SELECT 1 FROM page du WHERE du.id = ${aiUseLog.pageId} AND du.draft_undone_at >= ${aiUseLog.occurredAt}))`;

/** Take back a `logDraftKept` row whose words didn't reach the page. */
export async function undoDraftKept(ctx: AccessContext, id: string): Promise<void> {
  await ctx.db.delete(aiUseLog).where(and(eq(aiUseLog.id, id), eq(aiUseLog.feature, "draft_kept")));
}
