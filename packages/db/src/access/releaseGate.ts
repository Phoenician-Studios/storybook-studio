import { and, asc, eq, inArray, isNull, not, sql, type SQL } from "drizzle-orm";
import type { BookResource } from "@storybook-studio/policy";
import type { PreflightResult } from "@storybook-studio/book-layout";
import { auditLog, book, cover, moderationFlag, page, type printProducts } from "../schema";
import { authorize } from "./authorize";
import { getBookPreflight } from "./bookPreflight";
import { getBook, type BookView } from "./books";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadBookResource } from "./loaders";
import type { MediaBucket } from "./media/context";
import { hiddenPictureInBook, type ReleasePictureOptions } from "./media/moderation";
import { loadNotedPictures } from "./notedPictures";
import { parentKeepRefusal } from "./reviewRules";
import {
  authorizeFlagging,
  flagFieldRevision,
  flagStatements,
  keptForPrivatePrint,
  openBookFlagsWhere,
  scanStoryText,
  type StoryTextField,
  type StoryTextTarget,
} from "./storyText";

// The release gate (SS-106): before a book is approved for print, shared or
// published, every piece of its story text is scanned again, and the book
// must have no open moderation flag. A flagged book needs review first: the
// admin review queue (SS-110) resolves flags, and the gate then lets it
// through. Profanity flags also clear when the words are taken out
// (storyText.ts); personal-information flags only a reviewer clears
// (SS-110), except that the parent may keep one for a private print
// (SS-173, keepForPrivatePrint.ts): `book.approve` is the private-print
// release and lets a kept flag through; share links and the gallery never do. A review hold on the book (`needs_review` from the retention
// backstop, `blocked` by a reviewer) holds it too, until a reviewer clears it.
//
// `approveBook` is the parent approval gate (book.approve, grown-up PIN).
// Share links (book.createShareLink), the gallery (book.publishToGallery) and
// checkout must call `checkBookForRelease` with their own action before they
// act, and refuse unless it is cleared. A print order also needs the book to
// be `approved`, which a later flag undoes (see the save paths).

type PrintProduct = (typeof printProducts)[number];

export type ReleaseAction = "book.approve" | "book.createShareLink" | "book.publishToGallery";

/**
 * What a release makes (SS-173). `book.approve` approves the book for a
 * private print: the copy shipped to the family. Share links and the gallery
 * are public. A parent's keep on a personal-information flag counts only for
 * `private_print`; checkout prints only an approved book, so it is covered.
 */
export type ReleaseKind = "private_print" | "public";

export function releaseKindOf(action: ReleaseAction): ReleaseKind {
  return action === "book.approve" ? "private_print" : "public";
}

/** The open flags that hold a release of this kind. Internal. */
function holdingFlagsWhere(bookId: string, kind: ReleaseKind): SQL {
  return kind === "private_print" ? (and(openBookFlagsWhere(bookId), not(keptForPrivatePrint)) as SQL) : openBookFlagsWhere(bookId);
}

/** Where personal information was found, for the parent's review list. Never the text. */
export interface PersonalInfoSpot {
  readonly field: StoryTextField;
  /** The page's position (0-based) for page text and suggestions, else null. */
  readonly pagePosition: number | null;
  /** The page, for page text and suggestions, else null. With `field`, what a keep names. */
  readonly pageId: string | null;
  /**
   * The field's text revision (ms, 0 if never changed), or null for a
   * suggestion. A keep carries it, so it applies only to the words the
   * parent looked at.
   */
  readonly revision: number | null;
  /** The parent kept it for a private print, for these words (SS-173). Never counts for public releases. */
  readonly keptForPrivatePrint: boolean;
  /** The parent may keep it for a private print now (reviewRules.ts `parentKeepRefusal`). */
  readonly keepable: boolean;
}

/** Where a reviewer asked for a change (SS-110), for the parent's review list. Never the text or the category. */
export interface ChangeRequestSpot {
  /** The story-text field, or null for a flag on a picture. */
  readonly field: StoryTextField | null;
  readonly pagePosition: number | null;
}

export interface ReleaseCheck {
  /** What this check was for (SS-173). */
  readonly kind: ReleaseKind;
  /**
   * True when nothing holds the book for this kind of release. For a private
   * print, a personal-information flag the parent kept doesn't hold it; for
   * share links and the gallery it always does.
   */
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
export async function checkBookForRelease(
  ctx: AccessContext,
  bookId: string,
  action: ReleaseAction,
  options: ReleasePictureOptions = {},
): Promise<ReleaseCheck> {
  const resource = await authorizeRelease(ctx, bookId, action);
  return scanForRelease(ctx, resource, bookId, action, options);
}

async function authorizeRelease(ctx: AccessContext, bookId: string, action: ReleaseAction): Promise<BookResource> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, action, resource, { type: "book", id: bookId });
  if (resource === null) throw new Error("authorize() lets a missing book through");
  return resource;
}

async function scanForRelease(
  ctx: AccessContext,
  resource: BookResource,
  bookId: string,
  action: ReleaseAction,
  options: ReleasePictureOptions = {},
): Promise<ReleaseCheck> {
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

  return openFlagsCheck(ctx, bookId, releaseKindOf(action), options);
}

async function openFlagsCheck(ctx: AccessContext, bookId: string, kind: ReleaseKind, options: ReleasePictureOptions): Promise<ReleaseCheck> {
  const [open, [held]] = await ctx.db.batch([
    ctx.db
      .select({
        category: moderationFlag.category,
        source: moderationFlag.source,
        field: moderationFlag.field,
        pageId: moderationFlag.pageId,
        decision: moderationFlag.decision,
        escalatedBy: moderationFlag.escalatedBy,
        revision: flagFieldRevision,
        kept: sql<number>`${keptForPrivatePrint}`,
      })
      .from(moderationFlag)
      .where(openBookFlagsWhere(bookId)),
    ctx.db
      .select({
        hold: book.reviewHold,
        heldBy: book.reviewHoldBy,
        twoReviewers: book.reviewHoldTwoReviewers,
        hiddenPicture: sql<number>`${hiddenPictureInBook(bookId, options)}`,
      })
      .from(book)
      .where(eq(book.id, bookId)),
  ]);
  // SS-107: a picture image moderation holds or blocked holds the book like
  // a review hold, with the same generic "being checked" message.
  const onHold = (held?.hold !== null && held?.hold !== undefined) || Boolean(held?.hiddenPicture);

  const spots = open.filter((f) => f.source === "text_filter" && f.category === "personal_info" && f.field !== null);
  const requested = open.filter((f) => f.decision === "change_requested" && !spots.includes(f));
  const pageIds = [...new Set([...spots, ...requested].map((s) => s.pageId).filter((id): id is string => id !== null))];
  const positions = new Map(
    pageIds.length === 0
      ? []
      : (await ctx.db.select({ id: page.id, position: page.position }).from(page).where(inArray(page.id, pageIds))).map((p) => [p.id, p.position]),
  );
  const positionOf = (pageId: string | null) => (pageId === null ? null : (positions.get(pageId) ?? null));
  const hold = held?.hold ? { hold: held.hold, heldBy: held.heldBy, twoReviewers: held.twoReviewers } : null;
  const personalInfo = spots.map(
    (s): PersonalInfoSpot => ({
      field: s.field as StoryTextField,
      pagePosition: positionOf(s.pageId),
      pageId: s.pageId,
      revision: s.revision ?? null,
      keptForPrivatePrint: Boolean(s.kept),
      keepable: parentKeepRefusal(s, hold) === null && s.revision !== null,
    }),
  );
  const changesRequested = requested.map((r) => ({ field: r.field, pagePosition: positionOf(r.pageId) }));
  const otherReview = onHold || open.length > spots.length + requested.length;
  // A private print isn't held by a flag the parent kept (SS-173).
  const holding = kind === "private_print" ? open.filter((f) => !f.kept) : open;
  return { kind, cleared: holding.length === 0 && !onHold, personalInfo, changesRequested, otherReview };
}

/** Thrown when a book's print checks (SS-95) still have a blocking issue. `result` is safe to show the parent. */
export class BookNotPrintReadyError extends Error {
  override readonly name = "BookNotPrintReadyError";
  constructor(readonly result: PreflightResult) {
    super("Book doesn't pass its print checks");
  }
}

/** Thrown when the book changed while the gate was checking it (SS-96). Check it again. */
export class BookChangedError extends Error {
  override readonly name = "BookChangedError";
  constructor() {
    super("Book changed during approval");
  }
}

/**
 * Thrown when the book shows a picture moderation noted for the parent
 * (SS-205) that the approval doesn't say they were shown. Show it, ask again.
 */
export class NotedPicturesNotSeenError extends Error {
  override readonly name = "NotedPicturesNotSeenError";
  constructor() {
    super("Book has noted pictures the parent wasn't shown");
  }
}

/**
 * Send a book for a grown-up's approval (SS-96, `book.submitForReview`):
 * `draft` to `review`. The child (as a contributor) or the family's parent
 * sends it; only `approveBook` takes it on to `approved`. Sending a book
 * that is already in review or approved changes nothing.
 */
export async function submitBookForReview(ctx: AccessContext, bookId: string): Promise<BookView> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.submitForReview", resource, { type: "book", id: bookId });
  await ctx.db
    .update(book)
    .set({ status: "review", updatedAt: new Date() })
    .where(and(eq(book.id, bookId), eq(book.status, "draft")));
  const current = await getBook(ctx, bookId);
  if (current.status === "printed") throw new InvalidInputError("status");
  return current;
}

/**
 * The parent approval gate (SS-96, `book.approve`, grown-up PIN): a book in
 * `review` becomes `approved` only here, and only when
 *
 * - its words pass the release check (re-scanned; nothing holds it),
 * - its print checks (SS-95) for `product` have no blocking issue,
 * - the parent was shown every picture moderation noted for them (SS-205), and
 * - nothing in it changed while the gate checked it: the write re-checks the
 *   content revision it started from (bumped by triggers on every change to
 *   what the book prints), and in SQL that no flag that holds it appeared.
 *
 * Approval is recorded in `audit_log` in the same batch (IDs, the format
 * checked and the content revision; never content). Any later change to the
 * book sends it back to `review` (the triggers in
 * `0024_add_book_content_revision.sql`). Approving an approved book again
 * changes nothing. The format is the one the parent looked at; checkout runs
 * the print checks again for the format ordered.
 */
export interface ApproveBookOptions extends ReleasePictureOptions {
  /**
   * The grown-up's choice of the "Original art" spread (SS-131), stored with
   * the approval: the print checks run on the book as printed with it.
   */
  readonly originalArt?: boolean;
  /**
   * The noted pictures (SS-205, `listNotedPictures`) the approval screen
   * showed the parent, by asset ID. Any other one the book shows refuses the
   * approval, so leaving this out never skips the notice.
   */
  readonly seenNotedPictures?: readonly string[];
}

export async function approveBook(
  ctx: AccessContext,
  bucket: MediaBucket,
  bookId: string,
  product: PrintProduct,
  options: ApproveBookOptions = {},
): Promise<BookView> {
  const resource = await authorizeRelease(ctx, bookId, "book.approve");
  // The revision is read before anything is checked, so an edit that lands
  // during the checks below makes the approving write miss.
  const [before] = await ctx.db.select({ status: book.status, revision: book.contentRevision }).from(book).where(eq(book.id, bookId));
  if (!before) throw new Error("Book disappeared after authorization");
  if (before.status === "approved") return getBook(ctx, bookId);
  if (before.status !== "review") throw new InvalidInputError("status");
  const check = await scanForRelease(ctx, resource, bookId, "book.approve", options);
  if (!check.cleared) throw new BookNeedsReviewError(check);
  const originalArt = options.originalArt === true;
  const preflight = await getBookPreflight(ctx, bucket, bookId, product, { originalArt });
  if (!preflight.result.approvable) throw new BookNotPrintReadyError(preflight.result);
  // SS-205. A picture noted after this read moves the content revision on
  // (0038's trigger), so the write below misses.
  const seen = new Set(options.seenNotedPictures);
  const noted = await loadNotedPictures(ctx.db, bookId, { originalArt });
  if (noted.some((picture) => !seen.has(picture.assetId))) throw new NotedPicturesNotSeenError();

  const actor = ctx.actor;
  if (actor.kind !== "parent") throw new Error("authorize() let a non-parent approve");
  const now = new Date();
  const metadata = { product, contentRevision: before.revision, originalArt };
  const [updated] = await ctx.db.batch([
    ctx.db
      .update(book)
      .set({
        status: "approved",
        originalArtSpread: originalArt,
        // A different "Original art" choice changes what the book prints, so
        // the revision moves on with it: anything made for the old choice and
        // kept by revision (the parent's PDF, SS-104) is stale (Codex, PR #118).
        contentRevision: sql`CASE WHEN ${book.originalArtSpread} = ${originalArt ? 1 : 0} THEN ${book.contentRevision} ELSE ${book.contentRevision} + 1 END`,
        updatedAt: now,
      })
      .where(
        and(
          eq(book.id, bookId),
          eq(book.status, "review"),
          // Nothing the book prints changed since the checks above.
          eq(book.contentRevision, before.revision),
          // A review hold (SS-110) set in between still holds it.
          isNull(book.reviewHold),
          // Approving is the private-print release: a flag the parent kept for
          // these words doesn't hold it (SS-173), re-checked here in SQL.
          sql`NOT EXISTS (SELECT 1 FROM ${moderationFlag} WHERE ${holdingFlagsWhere(bookId, "private_print")})`,
          // SS-107: no picture image moderation holds or blocked (or, while it is on, left unchecked).
          sql`NOT ${hiddenPictureInBook(bookId, options)}`,
        ),
      )
      .returning({ id: book.id }),
    // insert().select() lists every column in schema order (schema/safety.ts).
    ctx.db.insert(auditLog).select(sql`
      SELECT ${crypto.randomUUID()}, ${now.getTime()}, ${actor.familyId}, 'parent', ${actor.parentUserId}, 'book.approve',
        'book', ${bookId}, ${JSON.stringify(metadata)}
      WHERE changes() > 0`),
  ]);
  if (updated.length === 0) {
    const [after] = await ctx.db.select({ status: book.status, revision: book.contentRevision }).from(book).where(eq(book.id, bookId));
    if (after?.status === "approved") return getBook(ctx, bookId);
    if (after?.status !== "review") throw new InvalidInputError("status");
    if (after.revision !== before.revision) throw new BookChangedError();
    throw new BookNeedsReviewError(await openFlagsCheck(ctx, bookId, "private_print", options));
  }
  return getBook(ctx, bookId);
}
