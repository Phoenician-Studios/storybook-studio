import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { book, cover, moderationFlag, page } from "../schema";
import { authorize } from "./authorize";
import { getBook, type BookView } from "./books";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadBookResource } from "./loaders";
import { authorizeFlagging, flagStatements, openBookFlagsWhere, scanStoryText, type StoryTextField, type StoryTextTarget } from "./storyText";

// The release gate (SS-106): before a book is approved for print, shared or
// published, every piece of its story text is scanned again, and the book
// must have no open moderation flag. A flagged book needs review first: the
// admin review queue (SS-110) resolves flags, and the gate then lets it
// through. Profanity flags also clear when the words are taken out
// (storyText.ts); personal-information flags only a reviewer clears
// (SS-110). A review hold on the book (`needs_review` from the retention
// backstop, `blocked` by a reviewer) holds it too, until a reviewer clears it.
//
// `approveBook` is the parent approval gate (book.approve, grown-up PIN).
// Share links (book.createShareLink), the gallery (book.publishToGallery) and
// checkout must call `checkBookForRelease` with their own action before they
// act, and refuse unless it is cleared. A print order also needs the book to
// be `approved`, which a later flag undoes (see the save paths).

export type ReleaseAction = "book.approve" | "book.createShareLink" | "book.publishToGallery";

/** Where personal information was found, for the parent's review list. Never the text. */
export interface PersonalInfoSpot {
  readonly field: StoryTextField;
  /** The page's position (0-based) for page text and suggestions, else null. */
  readonly pagePosition: number | null;
}

/** Where a reviewer asked for a change (SS-110), for the parent's review list. Never the text or the category. */
export interface ChangeRequestSpot {
  /** The story-text field, or null for a flag on a picture. */
  readonly field: StoryTextField | null;
  readonly pagePosition: number | null;
}

export interface ReleaseCheck {
  /** True when nothing holds the book: it may be approved, shared or published. */
  readonly cleared: boolean;
  /**
   * Open personal-information flags, so the parent can look at those pages.
   * Taking the words out doesn't clear one: a reviewer does (SS-110).
   */
  readonly personalInfo: readonly PersonalInfoSpot[];
  /**
   * Where a reviewer asked the family to change something (SS-110), other
   * than personal information (listed above). Field and page only.
   */
  readonly changesRequested: readonly ChangeRequestSpot[];
  /**
   * True when any other flag holds the book. The parent sees only a generic
   * "being checked" message: never the category, since telling a family that
   * a disclosure was flagged could put a child at risk (interim legal
   * positions, SS-109). A review hold on the book (`needs_review`,
   * `blocked`, SS-110) counts here too, with the same generic message.
   */
  readonly otherReview: boolean;
}

/** Thrown when a book can't be released yet. `check` is safe to show the parent. */
export class BookNeedsReviewError extends Error {
  override readonly name = "BookNeedsReviewError";
  constructor(readonly check: ReleaseCheck) {
    super("Book needs review");
  }
}

/**
 * Scan all of the book's text again, record any new flags, and say whether
 * the book may be released for `action`. Authorized as `action` itself
 * (the parent approval gate, with the grown-up PIN).
 */
export async function checkBookForRelease(ctx: AccessContext, bookId: string, action: ReleaseAction): Promise<ReleaseCheck> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, action, resource, { type: "book", id: bookId });
  if (resource === null) throw new Error("authorize() lets a missing book through");
  await authorizeFlagging(ctx, resource, bookId);

  const familyId = resource.family.familyId;
  const [[bookRow], pages, [coverRow]] = await ctx.db.batch([
    ctx.db.select({ title: book.title }).from(book).where(eq(book.id, bookId)),
    ctx.db.select({ id: page.id, text: page.text }).from(page).where(eq(page.bookId, bookId)).orderBy(asc(page.position)),
    ctx.db.select({ title: cover.title, backBlurb: cover.backBlurb, dedication: cover.dedication }).from(cover).where(eq(cover.bookId, bookId)),
  ]);
  if (!bookRow) throw new Error("Book disappeared after authorization");

  const texts: [StoryTextTarget, string][] = [
    [{ familyId, bookId, pageId: null, field: "book_title" }, bookRow.title],
    ...pages.map((p): [StoryTextTarget, string] => [{ familyId, bookId, pageId: p.id, field: "page_text" }, p.text]),
  ];
  if (coverRow) {
    texts.push(
      [{ familyId, bookId, pageId: null, field: "cover_title" }, coverRow.title],
      [{ familyId, bookId, pageId: null, field: "back_blurb" }, coverRow.backBlurb ?? ""],
      [{ familyId, bookId, pageId: null, field: "dedication" }, coverRow.dedication ?? ""],
    );
  }
  const now = new Date();
  const statements = texts.flatMap(([target, text]) => flagStatements(ctx.db, target, scanStoryText(text), now, { kind: "stored", text }));
  const [first, ...rest] = statements;
  if (first !== undefined) await ctx.db.batch([first, ...rest]);

  return openFlagsCheck(ctx, bookId);
}

async function openFlagsCheck(ctx: AccessContext, bookId: string): Promise<ReleaseCheck> {
  const [open, [held]] = await ctx.db.batch([
    ctx.db
      .select({
        category: moderationFlag.category,
        source: moderationFlag.source,
        field: moderationFlag.field,
        pageId: moderationFlag.pageId,
        decision: moderationFlag.decision,
      })
      .from(moderationFlag)
      .where(openBookFlagsWhere(bookId)),
    ctx.db.select({ hold: book.reviewHold }).from(book).where(eq(book.id, bookId)),
  ]);
  const onHold = held?.hold !== null && held?.hold !== undefined;

  const spots = open.filter((f) => f.source === "text_filter" && f.category === "personal_info" && f.field !== null);
  const requested = open.filter((f) => f.decision === "change_requested" && !spots.includes(f));
  const pageIds = [...new Set([...spots, ...requested].map((s) => s.pageId).filter((id): id is string => id !== null))];
  const positions = new Map(
    pageIds.length === 0
      ? []
      : (await ctx.db.select({ id: page.id, position: page.position }).from(page).where(inArray(page.id, pageIds))).map((p) => [p.id, p.position]),
  );
  const positionOf = (pageId: string | null) => (pageId === null ? null : (positions.get(pageId) ?? null));
  const personalInfo = spots.map((s) => ({ field: s.field as StoryTextField, pagePosition: positionOf(s.pageId) }));
  const changesRequested = requested.map((r) => ({ field: r.field, pagePosition: positionOf(r.pageId) }));
  const otherReview = onHold || open.length > spots.length + requested.length;
  return { cleared: open.length === 0 && !onHold, personalInfo, changesRequested, otherReview };
}

const approvableStatuses = ["draft", "review", "approved"] as const;

/**
 * The parent approval gate (book.approve, grown-up PIN): re-scan the book,
 * refuse with `BookNeedsReviewError` while anything holds it, else mark it
 * approved for print. The write itself re-checks in SQL that no open flag
 * appeared in between, so a flag recorded by a concurrent save still holds it.
 */
export async function approveBook(ctx: AccessContext, bookId: string): Promise<BookView> {
  const check = await checkBookForRelease(ctx, bookId, "book.approve");
  if (!check.cleared) throw new BookNeedsReviewError(check);

  const updated = await ctx.db
    .update(book)
    .set({ status: "approved", updatedAt: new Date() })
    .where(
      and(
        eq(book.id, bookId),
        inArray(book.status, approvableStatuses),
        // A review hold (SS-110) set in between still holds it.
        isNull(book.reviewHold),
        sql`NOT EXISTS (SELECT 1 FROM ${moderationFlag} WHERE ${openBookFlagsWhere(bookId)})`,
      ),
    )
    .returning({ id: book.id });
  if (updated.length === 0) {
    const current = await getBook(ctx, bookId);
    if (!approvableStatuses.some((s) => s === current.status)) throw new InvalidInputError("status");
    throw new BookNeedsReviewError(await openFlagsCheck(ctx, bookId));
  }
  return getBook(ctx, bookId);
}
