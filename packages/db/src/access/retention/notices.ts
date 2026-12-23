import { and, asc, eq } from "drizzle-orm";
import { book, retentionWarning } from "../../schema";
import { authorize } from "../authorize";
import type { AccessContext } from "../context";
import { loadBookResource, loadFamilyScope } from "../loaders";
import { shownTitle } from "../shownTitle";

// The retention warnings on the parent dashboard (SS-115): the channel that
// works today, while no email provider is set up. A parent sees which drafts
// will be deleted and when, and can keep one. An inactive-account warning
// never shows here: signing in to see it is what cancels it.

export interface RetentionNotice {
  readonly bookId: string;
  /** The draft's title as the family wrote it ("" if untitled). Shown to the family's parents only. */
  readonly title: string;
  /** The earliest the draft can be deleted. */
  readonly deletesAfter: Date;
}

/**
 * The family's drafts with a deletion warning, soonest first. The family's
 * parents (`retentionNotice.read`). Warnings made stale by an edit are left
 * out even before the nightly sweep deletes them.
 */
export async function listRetentionNotices(ctx: AccessContext, familyId: string): Promise<readonly RetentionNotice[]> {
  const scope = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "retentionNotice.read", { type: "family", family: scope }, { type: "family", id: familyId });
  const rows = await ctx.db
    .select({ bookId: book.id, title: shownTitle, deletesAfter: retentionWarning.deletesAfter, recordedAt: retentionWarning.recordedAt, lastEditedAt: book.lastEditedAt, status: book.status })
    .from(retentionWarning)
    .innerJoin(book, eq(book.id, retentionWarning.bookId))
    .where(and(eq(retentionWarning.familyId, familyId), eq(retentionWarning.kind, "untouched_draft")))
    .orderBy(asc(retentionWarning.deletesAfter));
  return rows
    .filter((r) => r.status === "draft" && r.lastEditedAt.getTime() < r.recordedAt.getTime())
    .map((r) => ({ bookId: r.bookId, title: r.title, deletesAfter: r.deletesAfter }));
}

/**
 * Keep a warned draft: counts as an edit (`last_edited_at` now) and clears
 * its warning, so the 12 months start again. Whoever may edit the book
 * (`book.update`: the family's parents, with VPC).
 */
export async function keepDraft(ctx: AccessContext, bookId: string): Promise<void> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.update", resource, { type: "book", id: bookId });
  const now = new Date();
  await ctx.db.batch([
    ctx.db.update(book).set({ lastEditedAt: now }).where(eq(book.id, bookId)),
    ctx.db.delete(retentionWarning).where(eq(retentionWarning.bookId, bookId)),
  ]);
}
