import { can } from "@storybook-studio/policy";
import { eq } from "drizzle-orm";
import { book } from "../schema";
import { authorize } from "./authorize";
import type { BookView } from "./books";
import type { AccessContext } from "./context";
import { loadBookPageResources, loadBookResource } from "./loaders";
import { shownTitle } from "./shownTitle";

// The web flipbook viewer's reads (SS-102, docs/flipbook-viewer.md). The
// viewer shows only a book that passed the parent approval gate (SS-96):
// `approved` or `printed`. Any change to what the book prints moves an
// approved book back to `review` inside the changing statement (the
// content-revision triggers, migration 0024), so it stops being readable
// here at once. The viewer reads the status before and after it loads the
// pages and compares `contentRevision`, so it never shows pages newer than
// the approval.

export interface BookForReading extends BookView {
  /** True only while the book is `approved` or `printed`. */
  readonly approved: boolean;
  /** `book.content_revision`: changes with every change to what the book prints. */
  readonly contentRevision: number;
}

const approvedStatuses: readonly BookView["status"][] = ["approved", "printed"];

/**
 * A book for the web flipbook viewer, authorized as `book.read` (the family's
 * parent and children, and an adult invited to the book; another family, a
 * signed-out visitor and a job are denied and the denial is audited). The
 * caller must show the book's pages only when `approved` is true.
 */
export async function getBookForReading(ctx: AccessContext, bookId: string): Promise<BookForReading> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", resource, { type: "book", id: bookId });
  const [row] = await ctx.db
    .select({
      id: book.id,
      familyId: book.familyId,
      title: shownTitle,
      mode: book.mode,
      status: book.status,
      lastEditedAt: book.lastEditedAt,
      originalArtSpread: book.originalArtSpread,
      contentRevision: book.contentRevision,
    })
    .from(book)
    .where(eq(book.id, bookId));
  if (!row) throw new Error("Book disappeared after authorization");
  return { ...row, approved: approvedStatuses.includes(row.status) };
}

/**
 * The pages of a book the actor could ask to hear read aloud (SS-102), in
 * page order: the pages where the policy would allow every step of a
 * read-aloud call for this actor (`aiAccess.read`, `aiQuota.consume` and
 * `aiUse.record`: may change the page, VPC and the family's `ai_features`
 * consent; never a staff view). Reading the list is `book.read`.
 *
 * It only decides whether the viewer shows "Hear this page": nothing here
 * calls a vendor, and the read-back endpoint authorizes every call again
 * (and audits a denial). Asking with `can` writes no audit row, so opening a
 * book as someone who may read it but not use AI on it isn't logged as a
 * denied attempt.
 */
export async function listReadAloudPages(ctx: AccessContext, bookId: string): Promise<string[]> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", resource, { type: "book", id: bookId });
  const pages = (await loadBookPageResources(ctx.db, bookId)) ?? [];
  return pages
    .filter((page) => can(ctx.actor, "aiAccess.read", page) && can(ctx.actor, "aiQuota.consume", page) && can(ctx.actor, "aiUse.record", page))
    .map((page) => page.pageId);
}
