import type { AdminActor, BookResource } from "@storybook-studio/policy";
import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import {
  asset,
  auditLog,
  book,
  childProfile,
  contributor,
  cover,
  family,
  moderationFlag,
  orderItem,
  page,
  printJob,
  type moderationCategories,
  type moderationFields,
  type moderationSources,
  type reviewDecisions,
  type reviewHolds,
} from "../schema";
import { authorize } from "./authorize";
import { versionIsCurrent } from "./currentVersion";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadBookResource } from "./loaders";
import type { MediaContext, SignedUrl } from "./media";
import { signReviewAssetDownload } from "./media/issue";
import {
  clearRefusal,
  escalateRefusal,
  flagProvenance,
  holdProvenance,
  jobReviewer,
  twoReviewerCategories,
} from "./reviewRules";
import { keptForPrivatePrint, openBookFlagsWhere, scanStoryText } from "./storyText";

// The staff moderation and print-QA review queue (SS-110, product plan §2,
// §6, §9). Staff only, through the policy layer:
//
// - `listReviewQueue` (staffQueue.review): open moderation flags (AI output,
//   story text, later images), books held for review (`needs_review` from the
//   retention backstop, `blocked` by a reviewer) and flagged print orders.
//   IDs, categories, fields and times only: never the book's words.
// - `viewReviewText`, `viewReviewPage`, `issueReviewPictureUrl`
//   (staffReview.viewContext): the flagged text and the page, read live from
//   the book on demand. Nothing is copied into the flag. Every view writes an
//   audit row (IDs only) before anything is returned.
// - `decideReviewItem` (staffReview.decide): approve, block, request a change
//   or escalate, each with a reason code from a closed list (never free text,
//   which could end up holding a child's words), audited in the same batch.
//
// The protocol (interim legal positions, SS-109; interim, pending attorney
// review): a child-safety flag (possible abuse, grooming, sexual content,
// self-harm) is never sent back to the family as a change request (that
// could tip off an abuser), and closing one as fine needs a second reviewer: it must be escalated first, and the person who
// escalated it can't also approve it. Any escalated flag needs a second
// reviewer to approve it.
//
// Staff may act on a book only while it is under staff review
// (`underStaffReview`: an open flag, a review hold or an active print job).

type ModerationSource = (typeof moderationSources)[number];
type ModerationCategory = (typeof moderationCategories)[number];
type ModerationField = (typeof moderationFields)[number];
type ReviewHold = (typeof reviewHolds)[number];
type StoredDecision = (typeof reviewDecisions)[number];

/** What a reviewer can do to a flag. */
export const flagDecisions = ["approve", "block", "request_change", "escalate"] as const;
export type FlagDecision = (typeof flagDecisions)[number];

/**
 * What a reviewer can do to a held book (a `needs_review` or `blocked` hold).
 * `escalate` only applies to a child-safety `needs_review` hold, which no one
 * has reviewed yet: the escalating reviewer becomes the first of the two.
 */
export const bookDecisions = ["approve", "block", "escalate"] as const;
export type BookDecision = (typeof bookDecisions)[number];

/**
 * The reason codes, one closed list per decision. The audit row holds the
 * code; there is no free-text note, so a reviewer never copies a child's
 * words into the log. Interim, pending attorney review (SS-109).
 */
export const reviewReasonCodes = {
  approve: ["no_issue_found", "fiction_in_context", "personal_info_removed", "acceptable_language", "print_ok"],
  block: ["personal_info_present", "unsafe_content", "third_party_ip", "print_defect", "policy_other"],
  request_change: ["remove_personal_info", "change_language", "replace_third_party_ip", "fix_print_issue"],
  escalate: ["possible_abuse_disclosure", "possible_exploitation", "legal_question", "second_opinion"],
} as const satisfies Record<FlagDecision, readonly string[]>;

export type ReviewReasonCode<D extends FlagDecision> = (typeof reviewReasonCodes)[D][number];

/**
 * Child-safety categories (the SS-109 protocol: possible abuse, grooming,
 * sexual content, self-harm). Never sent back to the family as a change
 * request, and closing one as fine needs a second reviewer. Interim, pending
 * attorney and child-safety expert review.
 */
export const childSafetyCategories: readonly ModerationCategory[] = twoReviewerCategories;

/** How a reviewer is named in `moderation_flag.resolved_by`. */
export function staffResolver(staffId: string): string {
  return `staff:${staffId}`;
}

/** Thrown when a decision isn't allowed on the item as it stands. `reason` is safe to show staff. */
export class ReviewNotAllowedError extends Error {
  override readonly name = "ReviewNotAllowedError";
  constructor(
    readonly reason: "not_open" | "not_held" | "second_reviewer_required" | "not_for_this_category" | "already_escalated" | "content_changed",
  ) {
    super(`Review decision not allowed: ${reason}`);
  }
}

/** A queue item: one moderation flag, or a held book. */
export type ReviewItemRef = { readonly kind: "flag"; readonly flagId: string } | { readonly kind: "book"; readonly bookId: string };

const opaqueId = z.string().min(1).max(64);
const refSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("flag"), flagId: opaqueId }),
  z.strictObject({ kind: z.literal("book"), bookId: opaqueId }),
]);

function parseRef(input: unknown): ReviewItemRef {
  const parsed = refSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError("item");
  return parsed.data;
}

function staffOf(ctx: AccessContext): AdminActor | null {
  return ctx.actor.kind === "admin" ? ctx.actor : null;
}

/** SQL: the book a flag belongs to, whether it names the book, a page or an asset. */
const flagBookId = sql<string | null>`coalesce(${moderationFlag.bookId},
  (SELECT book_id FROM page WHERE page.id = ${moderationFlag.pageId}),
  (SELECT book_id FROM asset WHERE asset.id = ${moderationFlag.assetId}))`;

// ---------------------------------------------------------------- the queue

export interface QueuedFlag {
  readonly flagId: string;
  readonly bookId: string | null;
  readonly source: ModerationSource;
  readonly category: ModerationCategory;
  /** The story-text field (text-filter flags), else null. */
  readonly field: ModerationField | null;
  /** The page's position (0-based), when the flag names a page. */
  readonly pagePosition: number | null;
  /** The flagged image (image moderation, SS-107), else null. Open it with `issueReviewPictureUrl` (audited). */
  readonly assetId: string | null;
  readonly flaggedAt: Date;
  /** `change_requested` or `escalated` while open, else null. */
  readonly decision: StoredDecision | null;
  /** True when the current reviewer escalated it: someone else must close it. */
  readonly escalatedByMe: boolean;
  /** For a change request: the field's words changed since, so it's ready to look at again. */
  readonly changedSinceDecision: boolean;
  /**
   * The parent kept it for a private print, for the current words (SS-173).
   * It still holds share links and the gallery; a reviewer's decision
   * overrides the keep.
   */
  readonly keptForPrivatePrint: boolean;
  /** The family is on legal hold (SS-66, SS-167): deletions are paused. */
  readonly legalHold: boolean;
}

export interface HeldBook {
  readonly bookId: string;
  readonly hold: ReviewHold;
  readonly heldSince: Date | null;
  readonly legalHold: boolean;
  /**
   * Two different reviewers are needed to lift the hold: a child-safety flag
   * is behind it, or a flag that was escalated for a second opinion.
   */
  readonly twoReviewers: boolean;
  /** The current reviewer set it (blocked or escalated it), so someone else must lift it. */
  readonly heldByMe: boolean;
  /** A two-reviewer hold the retention job set that no one has escalated yet. */
  readonly awaitingEscalation: boolean;
}

export interface FlaggedPrintJob {
  readonly printJobId: string;
  readonly bookId: string;
  readonly status: string;
  /** `preflight_failed`: the print file failed its checks. `book_held`: the book has an open flag or a hold. */
  readonly reason: "preflight_failed" | "book_held";
  readonly queuedAt: Date;
}

export interface ReviewQueue {
  readonly flags: readonly QueuedFlag[];
  readonly heldBooks: readonly HeldBook[];
  readonly printJobs: readonly FlaggedPrintJob[];
}

/** Most items of each kind the queue shows at once, oldest first. */
export const reviewQueueLimit = 200;

/** When the field's text last changed (ms), for a queued flag row. */
const fieldChangedAt = sql<number | null>`CASE ${moderationFlag.field}
  WHEN 'page_text' THEN (SELECT text_updated_at FROM page WHERE page.id = ${moderationFlag.pageId})
  WHEN 'book_title' THEN (SELECT title_updated_at FROM book b WHERE b.id = ${moderationFlag.bookId})
  WHEN 'cover_title' THEN (SELECT title_updated_at FROM cover c WHERE c.book_id = ${moderationFlag.bookId})
  WHEN 'back_blurb' THEN (SELECT back_blurb_updated_at FROM cover c WHERE c.book_id = ${moderationFlag.bookId})
  WHEN 'dedication' THEN (SELECT dedication_updated_at FROM cover c WHERE c.book_id = ${moderationFlag.bookId})
  ELSE NULL END`;

/**
 * The review queue (staffQueue.review): what needs a decision, oldest first,
 * with child-safety categories (possible abuse, grooming, sexual content,
 * self-harm) at the top. IDs, categories and times only.
 * The view itself is audited.
 */
export async function listReviewQueue(ctx: AccessContext): Promise<ReviewQueue> {
  await authorize(ctx, "staffQueue.review", { type: "staffQueue" }, { type: "staff_queue", id: null });
  const me = staffOf(ctx);
  if (me === null) throw new Error("authorize() lets a non-staff actor into the queue");

  const [flags, held, jobs] = await ctx.db.batch([
    ctx.db
      .select({
        flagId: moderationFlag.id,
        bookId: flagBookId,
        source: moderationFlag.source,
        category: moderationFlag.category,
        field: moderationFlag.field,
        pagePosition: sql<number | null>`(SELECT position FROM page WHERE page.id = ${moderationFlag.pageId})`,
        assetId: moderationFlag.assetId,
        flaggedAt: moderationFlag.createdAt,
        decision: moderationFlag.decision,
        escalatedBy: moderationFlag.escalatedBy,
        decidedAt: moderationFlag.decidedAt,
        changedAt: fieldChangedAt,
        kept: sql<number>`${keptForPrivatePrint}`,
        legalHold: family.legalHold,
      })
      .from(moderationFlag)
      .innerJoin(family, eq(family.id, moderationFlag.familyId))
      .where(eq(moderationFlag.status, "open"))
      .orderBy(sql`CASE WHEN ${inArray(moderationFlag.category, [...childSafetyCategories])} THEN 0 ELSE 1 END`, asc(moderationFlag.createdAt))
      .limit(reviewQueueLimit),
    ctx.db
      .select({
        bookId: book.id,
        hold: book.reviewHold,
        heldSince: book.reviewHoldAt,
        heldBy: book.reviewHoldBy,
        twoReviewers: book.reviewHoldTwoReviewers,
        legalHold: family.legalHold,
      })
      .from(book)
      .innerJoin(family, eq(family.id, book.familyId))
      .where(isNotNull(book.reviewHold))
      .orderBy(asc(book.reviewHoldAt))
      .limit(reviewQueueLimit),
    ctx.db
      .select({ printJobId: printJob.id, bookId: orderItem.bookId, status: printJob.status, queuedAt: printJob.createdAt })
      .from(printJob)
      .innerJoin(orderItem, eq(orderItem.id, printJob.orderItemId))
      .innerJoin(book, eq(book.id, orderItem.bookId))
      .where(
        or(
          eq(printJob.status, "preflight_failed"),
          and(
            // `rendered` (SS-97): the PDFs wait for submission, so a flag or hold must keep the job in view.
            inArray(printJob.status, ["queued", "rendering", "rendered", "submitted", "in_production"]),
            or(isNotNull(book.reviewHold), sql`EXISTS (SELECT 1 FROM moderation_flag WHERE ${openBookFlagsWhere(sql`${orderItem.bookId}`)})`),
          ),
        ),
      )
      .orderBy(asc(printJob.createdAt))
      .limit(reviewQueueLimit),
    ctx.db.insert(auditLog).values({
      actorType: "staff",
      actorId: me.staffId,
      action: "staffQueue.view",
      resourceType: "staff_queue",
      resourceId: null,
    }),
  ]);

  return {
    flags: flags.map((f) => ({
      flagId: f.flagId,
      bookId: f.bookId,
      source: f.source,
      category: f.category,
      field: f.field,
      pagePosition: f.pagePosition,
      assetId: f.assetId,
      flaggedAt: f.flaggedAt,
      decision: f.decision,
      escalatedByMe: f.escalatedBy === me.staffId,
      changedSinceDecision:
        f.decision === "change_requested" && f.decidedAt !== null && f.changedAt !== null && Number(f.changedAt) > f.decidedAt.getTime(),
      keptForPrivatePrint: Boolean(f.kept),
      legalHold: f.legalHold,
    })),
    heldBooks: held.flatMap((b) =>
      b.hold === null
        ? []
        : [
            {
              bookId: b.bookId,
              hold: b.hold,
              heldSince: b.heldSince,
              legalHold: b.legalHold,
              twoReviewers: b.twoReviewers,
              heldByMe: b.heldBy === me.staffId,
              awaitingEscalation: escalateRefusal({ hold: b.hold, heldBy: b.heldBy, twoReviewers: b.twoReviewers }) === null,
            },
          ],
    ),
    printJobs: jobs.flatMap((j) =>
      j.bookId === null
        ? []
        : [{ printJobId: j.printJobId, bookId: j.bookId, status: j.status, reason: j.status === "preflight_failed" ? ("preflight_failed" as const) : ("book_held" as const), queuedAt: j.queuedAt }],
    ),
  };
}

// ------------------------------------------------------- loading an item

interface FlagRow {
  readonly id: string;
  readonly familyId: string;
  readonly bookId: string | null;
  readonly pageId: string | null;
  readonly source: ModerationSource;
  readonly category: ModerationCategory;
  readonly field: ModerationField | null;
  readonly status: string;
  readonly escalatedBy: string | null;
  readonly createdAt: Date;
}

interface LoadedItem {
  readonly book: BookResource | null;
  readonly bookId: string;
  readonly flag: FlagRow | null;
}

async function loadItem(ctx: AccessContext, ref: ReviewItemRef): Promise<LoadedItem> {
  if (ref.kind === "book") return { book: await loadBookResource(ctx.db, ref.bookId), bookId: ref.bookId, flag: null };
  const [row] = await ctx.db
    .select({
      id: moderationFlag.id,
      familyId: moderationFlag.familyId,
      bookId: flagBookId,
      pageId: moderationFlag.pageId,
      source: moderationFlag.source,
      category: moderationFlag.category,
      field: moderationFlag.field,
      status: moderationFlag.status,
      escalatedBy: moderationFlag.escalatedBy,
      createdAt: moderationFlag.createdAt,
    })
    .from(moderationFlag)
    .where(eq(moderationFlag.id, ref.flagId));
  // A flag with no book (none today) can't be reviewed here: treated as missing.
  if (!row || row.bookId === null) return { book: null, bookId: "", flag: null };
  const resource = await loadBookResource(ctx.db, row.bookId);
  // A flag filed under another family than its book's is a data error: treated as missing.
  if (resource === null || resource.family.familyId !== row.familyId) return { book: null, bookId: row.bookId, flag: null };
  return { book: resource, bookId: row.bookId, flag: row };
}

function targetOf(ref: ReviewItemRef) {
  return ref.kind === "flag" ? { type: "moderation_flag", id: ref.flagId } : { type: "book", id: ref.bookId };
}

/** Authorize `action` on the item's book. A missing flag or book is denied like someone else's. */
async function authorizeItem(ctx: AccessContext, action: "staffReview.viewContext" | "staffReview.decide", ref: ReviewItemRef) {
  const item = await loadItem(ctx, ref);
  await authorize(ctx, action, item.book, targetOf(ref));
  const me = staffOf(ctx);
  if (item.book === null || me === null) throw new Error("authorize() lets a missing item or a non-staff actor through");
  return { ...item, book: item.book, me };
}

/**
 * Staff review rows go in `audit_log` with `family_id` null and the family in
 * `metadata.resourceFamilyId`. The family's parents may read the rows filed
 * under their family (auditLog.read), and they must never learn that a
 * reviewer looked at or decided on their book: telling a family a
 * child-safety flag was reviewed could tip off an abuser (SS-109). Staff
 * read the rows by resource; the 3-year audit-log rule keys on the metadata.
 */
function viewAudit(ctx: AccessContext, staffId: string, familyId: string, ref: ReviewItemRef, view: string, extra: Record<string, string | null> = {}) {
  const target = targetOf(ref);
  return ctx.db.insert(auditLog).values({
    familyId: null,
    actorType: "staff",
    actorId: staffId,
    action: "staffReview.viewContext",
    resourceType: target.type,
    resourceId: target.id,
    metadata: { view, resourceFamilyId: familyId, ...extra },
  });
}

/** Every stored text field of the book as it is now, with its revision. Internal: authorize first. */
async function loadBookTexts(ctx: AccessContext, bookId: string): Promise<ReviewText[]> {
  const [[bookRow], [coverRow], pages] = await ctx.db.batch([
    ctx.db.select({ title: book.title, titleAt: book.titleUpdatedAt }).from(book).where(eq(book.id, bookId)),
    ctx.db
      .select({
        title: cover.title,
        backBlurb: cover.backBlurb,
        dedication: cover.dedication,
        titleAt: cover.titleUpdatedAt,
        backBlurbAt: cover.backBlurbUpdatedAt,
        dedicationAt: cover.dedicationUpdatedAt,
      })
      .from(cover)
      .where(eq(cover.bookId, bookId)),
    ctx.db
      .select({ id: page.id, position: page.position, text: page.text, textAt: page.textUpdatedAt })
      .from(page)
      .where(eq(page.bookId, bookId))
      .orderBy(asc(page.position)),
  ]);
  const rev = (at: Date | null | undefined) => at?.getTime() ?? 0;
  return [
    { field: "book_title", pageId: null, pagePosition: null, text: bookRow?.title ?? "", revision: rev(bookRow?.titleAt) },
    ...(coverRow
      ? [
          { field: "cover_title" as const, pageId: null, pagePosition: null, text: coverRow.title, revision: rev(coverRow.titleAt) },
          { field: "back_blurb" as const, pageId: null, pagePosition: null, text: coverRow.backBlurb ?? "", revision: rev(coverRow.backBlurbAt) },
          { field: "dedication" as const, pageId: null, pagePosition: null, text: coverRow.dedication ?? "", revision: rev(coverRow.dedicationAt) },
        ]
      : []),
    ...pages.map((p) => ({ field: "page_text" as const, pageId: p.id, pagePosition: p.position, text: p.text, revision: rev(p.textAt) })),
  ];
}

/** The key a held-book approval uses for one text field's revision: `field:pageId` (`field:` off a page). */
export function revisionKey(text: { readonly field: ModerationField; readonly pageId: string | null }): string {
  return `${text.field}:${text.pageId ?? ""}`;
}

/** SQL: the field's words are still at `revision` (its text timestamp, 0 if never recorded). */
function stillAtRevision(bookId: string, text: ReviewText): SQL {
  switch (text.field) {
    case "page_text":
      return sql`EXISTS (SELECT 1 FROM page WHERE id = ${text.pageId} AND book_id = ${bookId} AND coalesce(text_updated_at, 0) = ${text.revision})`;
    case "book_title":
      return sql`EXISTS (SELECT 1 FROM book WHERE id = ${bookId} AND coalesce(title_updated_at, 0) = ${text.revision})`;
    case "cover_title":
      return sql`EXISTS (SELECT 1 FROM cover WHERE book_id = ${bookId} AND coalesce(title_updated_at, 0) = ${text.revision})`;
    case "back_blurb":
      return sql`EXISTS (SELECT 1 FROM cover WHERE book_id = ${bookId} AND coalesce(back_blurb_updated_at, 0) = ${text.revision})`;
    case "dedication":
      return sql`EXISTS (SELECT 1 FROM cover WHERE book_id = ${bookId} AND coalesce(dedication_updated_at, 0) = ${text.revision})`;
    case "suggestion":
      return sql`0`;
  }
}

// ------------------------------------------------------- the context views

/** One piece of the book's text as it is now, read live. */
export interface ReviewText {
  readonly field: ModerationField;
  readonly pageId: string | null;
  readonly pagePosition: number | null;
  /** The text as stored now; null for a suggestion, which isn't stored yet. */
  readonly text: string | null;
  /**
   * When this field's words last changed (ms, 0 if never recorded). An
   * approval passes it back, and is refused if the words changed since.
   */
  readonly revision: number;
}

/**
 * The flagged text as the book holds it now (staffReview.viewContext): for a
 * flag, its field; for a held book, every text field. Read live, never from
 * the flag. Audited before it is returned.
 */
export async function viewReviewText(ctx: AccessContext, input: ReviewItemRef): Promise<readonly ReviewText[]> {
  const ref = parseRef(input);
  const { book: resource, bookId, flag, me } = await authorizeItem(ctx, "staffReview.viewContext", ref);
  await viewAudit(ctx, me.staffId, resource.family.familyId, ref, "text", { bookId, field: flag?.field ?? null });

  const all = await loadBookTexts(ctx, bookId);
  const pages = all.filter((t) => t.field === "page_text");
  if (flag === null) return all;
  if (flag.field === "suggestion") {
    const position = pages.find((p) => p.pageId === flag.pageId)?.pagePosition ?? null;
    return [{ field: "suggestion", pageId: flag.pageId, pagePosition: position, text: null, revision: 0 }];
  }
  if (flag.field === null) {
    // AI output and image flags name no text field: show the page's text, if any.
    return all.filter((t) => t.field === "page_text" && t.pageId === flag.pageId);
  }
  return all.filter((t) => t.field === flag.field && (t.field !== "page_text" || t.pageId === flag.pageId));
}

/** One page as a reviewer sees it, read live from the book. */
export interface ReviewPage {
  readonly pageId: string;
  readonly position: number;
  readonly layout: string;
  readonly text: string;
  /** The child's original drawing, if any. Open it with `issueReviewPictureUrl` (audited). */
  readonly drawingAssetId: string | null;
  /**
   * The picture the book shows and prints: the AI version chosen for the
   * page (made from its current original, SS-86), else the original.
   */
  readonly shownAssetId: string | null;
  /** True when `shownAssetId` is a chosen AI version, not the child's original. */
  readonly shownIsAiVersion: boolean;
  /**
   * The age band of the child credited as the page's writer, if a child.
   * Only the age band: no nickname or anything else about the child
   * (the abuse-disclosure protocol allows a reviewer the page text, nickname
   * and age band at most; SS-109, interim, pending attorney review).
   */
  readonly writerAgeBand: string | null;
}

const pageInput = z.strictObject({ pageId: opaqueId.optional() });

/**
 * The flagged page (staffReview.viewContext), on demand: its text, layout,
 * drawing reference and the writer's age band. For a flag, the page it names;
 * for a held book, the page `pageId` names (it must be in the book). Audited
 * before it is returned.
 */
export async function viewReviewPage(ctx: AccessContext, input: ReviewItemRef, options: { readonly pageId?: string } = {}): Promise<ReviewPage> {
  const ref = parseRef(input);
  const parsed = pageInput.safeParse(options);
  if (!parsed.success) throw new InvalidInputError("pageId");
  const { book: resource, bookId, flag, me } = await authorizeItem(ctx, "staffReview.viewContext", ref);
  const pageId = flag !== null ? flag.pageId : (parsed.data.pageId ?? null);
  if (pageId === null) throw new InvalidInputError("pageId");

  const [row] = await ctx.db
    .select({
      pageId: page.id,
      position: page.position,
      layout: page.layout,
      text: page.text,
      drawingAssetId: page.drawingAssetId,
      // The chosen AI version, counted only while made from the current original (as aiVersions.ts shows it).
      // SS-107 (code-review, PR #87): a chosen version image moderation hides isn't the page's picture.
      chosenAssetId: sql<string | null>`(SELECT v.asset_id FROM ai_version v JOIN asset va ON va.id = v.asset_id
        WHERE v.page_id = ${page.id} AND v.slot = 'drawing' AND v.chosen_at IS NOT NULL AND ${versionIsCurrent("v", "page")}
          AND va.moderation_status IN ('unchecked', 'passed')
        LIMIT 1)`,
      writerAgeBand: childProfile.ageBand,
    })
    .from(page)
    .leftJoin(contributor, eq(contributor.id, page.writerContributorId))
    .leftJoin(childProfile, eq(childProfile.id, contributor.childProfileId))
    .where(and(eq(page.id, pageId), eq(page.bookId, bookId)));
  if (!row) throw new InvalidInputError("pageId");
  await viewAudit(ctx, me.staffId, resource.family.familyId, ref, "page", { bookId, pageId });
  const { chosenAssetId, ...view } = row;
  return { ...view, shownAssetId: chosenAssetId ?? row.drawingAssetId, shownIsAiVersion: chosenAssetId !== null };
}

/**
 * A short-lived URL for a drawing on a queued book (staffReview.viewContext,
 * then asset.read), audited before it is issued. The asset must belong to the
 * item's book.
 */
export async function issueReviewPictureUrl(ctx: AccessContext, media: MediaContext, input: ReviewItemRef, assetId: string): Promise<SignedUrl> {
  const ref = parseRef(input);
  if (!opaqueId.safeParse(assetId).success) throw new InvalidInputError("assetId");
  const { book: resource, bookId, me } = await authorizeItem(ctx, "staffReview.viewContext", ref);
  const [row] = await ctx.db
    .select({ id: asset.id, key: asset.r2Key, status: asset.status })
    .from(asset)
    .where(and(eq(asset.id, assetId), eq(asset.bookId, bookId)));
  if (!row || row.status !== "ready") throw new InvalidInputError("assetId");
  await viewAudit(ctx, me.staffId, resource.family.familyId, ref, "picture", { bookId, assetId });
  // SS-107: a reviewer must see the image moderation hid (held or blocked),
  // which a family download URL never serves.
  return signReviewAssetDownload(media, row.id, row.key);
}

// ------------------------------------------------------- decisions

const flagDecisionSchema = z.discriminatedUnion("decision", [
  z.strictObject({
    kind: z.literal("flag"),
    flagId: opaqueId,
    decision: z.literal("approve"),
    reasonCode: z.enum(reviewReasonCodes.approve),
    /** The field revision the reviewer read (`ReviewText.revision`). Required for a flag on stored text. */
    revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  }),
  z.strictObject({ kind: z.literal("flag"), flagId: opaqueId, decision: z.literal("block"), reasonCode: z.enum(reviewReasonCodes.block) }),
  z.strictObject({
    kind: z.literal("flag"),
    flagId: opaqueId,
    decision: z.literal("request_change"),
    reasonCode: z.enum(reviewReasonCodes.request_change),
  }),
  z.strictObject({ kind: z.literal("flag"), flagId: opaqueId, decision: z.literal("escalate"), reasonCode: z.enum(reviewReasonCodes.escalate) }),
]);

const bookDecisionSchema = z.discriminatedUnion("decision", [
  z.strictObject({
    kind: z.literal("book"),
    bookId: opaqueId,
    decision: z.literal("approve"),
    reasonCode: z.enum(reviewReasonCodes.approve),
    /**
     * The revision of every text field the reviewer read (`ReviewText.revision`
     * from `viewReviewText` on the held book), by `revisionKey`.
     */
    revisions: z
      .record(z.string().min(1).max(100), z.number().int().min(0).max(Number.MAX_SAFE_INTEGER))
      .refine((r) => Object.keys(r).length <= 1000),
  }),
  z.strictObject({ kind: z.literal("book"), bookId: opaqueId, decision: z.literal("block"), reasonCode: z.enum(reviewReasonCodes.block) }),
  z.strictObject({ kind: z.literal("book"), bookId: opaqueId, decision: z.literal("escalate"), reasonCode: z.enum(reviewReasonCodes.escalate) }),
]);

export type ReviewDecisionInput = z.infer<typeof flagDecisionSchema> | z.infer<typeof bookDecisionSchema>;

/**
 * What a decision resolved, for the time-to-resolve metric (no IDs). Null
 * when the decision leaves the item open (request change, escalate).
 */
export interface ResolvedReview {
  readonly item: "flag" | "book_hold";
  /** The flag's source and category, or the hold for a book. */
  readonly source: ModerationSource | ReviewHold;
  readonly category: ModerationCategory | null;
  readonly decision: "approve" | "block";
  /** From the flag being raised (or the hold set) to this decision. */
  readonly msToResolve: number;
}

export interface ReviewOutcome {
  readonly resolved: ResolvedReview | null;
}

function parseDecision(input: unknown): ReviewDecisionInput {
  const kind = typeof input === "object" && input !== null && "kind" in input ? (input as { kind: unknown }).kind : undefined;
  const parsed = (kind === "book" ? bookDecisionSchema : flagDecisionSchema).safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path[0] ?? "input"));
  return parsed.data;
}

/** An approved book goes back to `review`, so a print order can't use an approval given before a block. */
function unapprove(ctx: AccessContext, bookId: string, landed: SQL) {
  return ctx.db.update(book).set({ status: "review" }).where(and(eq(book.id, bookId), eq(book.status, "approved"), landed));
}

/**
 * The audit row for a decision, written only if the decision's own update
 * changed a row. Put it in the batch **straight after** that update:
 * `changes()` is the row count of the statement just before it, so a
 * reviewer who lost a race (the other batch got there first) leaves no row
 * claiming a decision that was refused (Codex, PR #45). `landed` re-checks
 * the resulting state as well.
 */
function decisionAudit(
  ctx: AccessContext,
  staffId: string,
  familyId: string,
  ref: ReviewItemRef,
  decision: string,
  metadata: Record<string, string | null>,
  at: number,
  landed: SQL,
  id: string = crypto.randomUUID(),
) {
  const target = targetOf(ref);
  // insert().select() lists every column in schema order (schema/safety.ts).
  // Filed with family_id null, the family in the metadata (see viewAudit).
  return ctx.db.insert(auditLog).select(sql`
    SELECT ${id}, ${at}, NULL, 'staff', ${staffId}, ${`staffReview.${decision}`},
      ${target.type}, ${target.id}, ${JSON.stringify({ ...metadata, resourceFamilyId: familyId })}
    WHERE changes() > 0 AND ${landed}`);
}

/**
 * Decide one queue item (staffReview.decide), with a reason code:
 *
 * - flag `approve`: resolves it; the release gate stops counting it. A
 *   possible abuse disclosure, or any escalated flag, needs a second reviewer.
 * - flag `block`: resolves it and holds the book (`blocked`) until a reviewer
 *   approves the book; an approved book goes back to `review`.
 * - flag `request_change`: keeps it open and tells the family where to look
 *   (field and page only, through the release check). Never for a possible
 *   abuse disclosure.
 * - flag `escalate`: keeps it open for a second reviewer.
 * - book `approve`: clears a `needs_review` or `blocked` hold. Open flags still
 *   hold the book until each is decided.
 * - book `block`: holds the book (`blocked`).
 *
 * The change and its audit row land in one batch; a decision on an item that
 * changed in between is refused (`ReviewNotAllowedError`).
 */
export async function decideReviewItem(ctx: AccessContext, input: ReviewDecisionInput, now: Date = new Date()): Promise<ReviewOutcome> {
  return decideOnce(ctx, input, now, false);
}

/** One attempt. A block whose flag changed under it (escalated in between) retries once, from fresh state. */
async function decideOnce(ctx: AccessContext, input: ReviewDecisionInput, now: Date, retried: boolean): Promise<ReviewOutcome> {
  const decision = parseDecision(input);
  const ref: ReviewItemRef = decision.kind === "flag" ? { kind: "flag", flagId: decision.flagId } : { kind: "book", bookId: decision.bookId };
  const { book: resource, bookId, flag, me } = await authorizeItem(ctx, "staffReview.decide", ref);
  const familyId = resource.family.familyId;
  const at = now.getTime();
  const resolver = staffResolver(me.staffId);

  if (decision.kind === "book") return decideBook(ctx, decision, ref, bookId, familyId, me.staffId, now);
  if (flag === null) throw new Error("A flag decision without its flag");
  if (flag.status !== "open") throw new ReviewNotAllowedError("not_open");
  const isProtected = childSafetyCategories.includes(flag.category);
  const metadata = { reasonCode: decision.reasonCode, bookId, source: flag.source, category: flag.category };

  switch (decision.decision) {
    case "approve": {
      // Who may clear a flag as fine: reviewRules.ts (one rule for every path).
      const refused = clearRefusal(flagProvenance(flag), me.staffId);
      if (refused !== null) throw new ReviewNotAllowedError(refused);
      // A flag on stored text is approved only for the words the reviewer
      // read: an edit in between would otherwise count as reviewed
      // (storyText.ts keeps a reviewer's decision for the words before it).
      const bound = flag.field !== null && flag.field !== "suggestion";
      if (bound && decision.revision === undefined) throw new InvalidInputError("revision");
      const [updated] = await ctx.db.batch([
        ctx.db
          .update(moderationFlag)
          .set({ status: "resolved", decision: "approved", decidedAt: now, resolvedBy: resolver, resolvedAt: now })
          .where(
            and(
              eq(moderationFlag.id, flag.id),
              eq(moderationFlag.status, "open"),
              flag.escalatedBy === null ? isNull(moderationFlag.escalatedBy) : and(eq(moderationFlag.escalatedBy, flag.escalatedBy), ne(moderationFlag.escalatedBy, me.staffId)),
              bound ? sql`coalesce(${fieldChangedAt}, 0) = ${decision.revision ?? -1}` : undefined,
            ),
          )
          .returning({ id: moderationFlag.id }),
        decisionAudit(ctx, me.staffId, familyId, ref, "approve", metadata, at, flagLanded(flag.id, "approved", at, resolver)),
        // SS-107: approving an image flag shows the image again (`passed`).
        // A block leaves it `blocked`: hidden for good.
        ctx.db
          .update(asset)
          .set({ moderationStatus: "passed", moderatedAt: now })
          .where(
            and(
              sql`${asset.id} = (SELECT asset_id FROM moderation_flag WHERE id = ${flag.id} AND source = 'image_moderation')`,
              ne(asset.moderationStatus, "passed"),
              sql`${flagLanded(flag.id, "approved", at, resolver)}`,
            ),
          ),
      ]);
      if (updated.length === 0) {
        const [still] = await ctx.db.select({ status: moderationFlag.status }).from(moderationFlag).where(eq(moderationFlag.id, flag.id));
        throw new ReviewNotAllowedError(bound && still?.status === "open" ? "content_changed" : "not_open");
      }
      return { resolved: { item: "flag", source: flag.source, category: flag.category, decision: "approve", msToResolve: Math.max(0, at - flag.createdAt.getTime()) } };
    }
    case "block": {
      const [updated] = await ctx.db.batch([
        ctx.db
          .update(moderationFlag)
          .set({ status: "resolved", decision: "blocked", decidedAt: now, resolvedBy: resolver, resolvedAt: now })
          .where(
            and(
              eq(moderationFlag.id, flag.id),
              eq(moderationFlag.status, "open"),
              // The hold's two-reviewer mark comes from this snapshot of the
              // flag, so the block lands only while the flag is still as read:
              // an escalation in between makes it retry (Codex, PR #45).
              flag.escalatedBy === null ? isNull(moderationFlag.escalatedBy) : eq(moderationFlag.escalatedBy, flag.escalatedBy),
            ),
          )
          .returning({ id: moderationFlag.id }),
        decisionAudit(ctx, me.staffId, familyId, ref, "block", metadata, at, flagLanded(flag.id, "blocked", at, resolver)),
        ctx.db
          .update(book)
          // An escalated flag asked for a second opinion, whatever its category:
          // the hold it leaves needs a second reviewer to lift, as a
          // child-safety block does (Codex, PR #45).
          .set(blockHold(me.staffId, now, flagProvenance(flag).twoReviewers))
          .where(and(eq(book.id, bookId), sql`${flagLanded(flag.id, "blocked", at, resolver)}`)),
        // SS-107: blocking an image flag hides the image (a flag for a person,
        // on an image moderation couldn't check, leaves it `unchecked`).
        ctx.db
          .update(asset)
          .set({ moderationStatus: "blocked", moderatedAt: now })
          .where(
            and(
              sql`${asset.id} = (SELECT asset_id FROM moderation_flag WHERE id = ${flag.id} AND source = 'image_moderation')`,
              ne(asset.moderationStatus, "blocked"),
              sql`${flagLanded(flag.id, "blocked", at, resolver)}`,
            ),
          ),
        unapprove(ctx, bookId, flagLanded(flag.id, "blocked", at, resolver)),
      ]);
      if (updated.length === 0) {
        const [still] = await ctx.db.select({ status: moderationFlag.status }).from(moderationFlag).where(eq(moderationFlag.id, flag.id));
        if (still?.status === "open" && !retried) return decideOnce(ctx, input, new Date(), true);
        throw new ReviewNotAllowedError("not_open");
      }
      return { resolved: { item: "flag", source: flag.source, category: flag.category, decision: "block", msToResolve: Math.max(0, at - flag.createdAt.getTime()) } };
    }
    case "request_change": {
      if (isProtected) throw new ReviewNotAllowedError("not_for_this_category");
      const [updated] = await ctx.db.batch([
        ctx.db
          .update(moderationFlag)
          .set({ decision: "change_requested", decidedAt: now })
          .where(and(eq(moderationFlag.id, flag.id), eq(moderationFlag.status, "open")))
          .returning({ id: moderationFlag.id }),
        decisionAudit(ctx, me.staffId, familyId, ref, "request_change", metadata, at, openDecisionLanded(flag.id, "change_requested", at)),
        // The flag stays open, and a parent's keep for a private print no
        // longer covers it (SS-173): a print approval given with the keep
        // doesn't stand (Codex, PR #53).
        unapproveIfLanded(ctx, bookId, openDecisionLanded(flag.id, "change_requested", at)),
      ]);
      if (updated.length === 0) throw new ReviewNotAllowedError("not_open");
      return { resolved: null };
    }
    case "escalate": {
      if (flag.escalatedBy !== null) throw new ReviewNotAllowedError("already_escalated");
      const [updated] = await ctx.db.batch([
        ctx.db
          .update(moderationFlag)
          .set({ decision: "escalated", decidedAt: now, escalatedBy: me.staffId, escalatedAt: now })
          .where(and(eq(moderationFlag.id, flag.id), eq(moderationFlag.status, "open"), isNull(moderationFlag.escalatedBy)))
          .returning({ id: moderationFlag.id }),
        decisionAudit(ctx, me.staffId, familyId, ref, "escalate", metadata, at, openDecisionLanded(flag.id, "escalated", at)),
        // The flag stays open, and a parent's keep for a private print no
        // longer covers it (SS-173): a print approval given with the keep
        // doesn't stand (Codex, PR #53).
        unapproveIfLanded(ctx, bookId, openDecisionLanded(flag.id, "escalated", at)),
      ]);
      if (updated.length === 0) throw new ReviewNotAllowedError("already_escalated");
      return { resolved: null };
    }
  }
}

/** Send an approved book back to `review`, once `landed` holds. Put it after the decision's audit row (which reads changes()). */
function unapproveIfLanded(ctx: AccessContext, bookId: string, landed: SQL) {
  return ctx.db
    .update(book)
    .set({ status: "review" })
    .where(and(eq(book.id, bookId), eq(book.status, "approved"), landed));
}

/** SQL: this batch's resolving update landed on the flag. */
function flagLanded(flagId: string, decision: StoredDecision, at: number, resolver: string): SQL {
  return sql`EXISTS (SELECT 1 FROM moderation_flag WHERE id = ${flagId} AND decision = ${decision} AND decided_at = ${at} AND resolved_by = ${resolver})`;
}

/** SQL: this batch's update that keeps the flag open landed. */
function openDecisionLanded(flagId: string, decision: StoredDecision, at: number): SQL {
  return sql`EXISTS (SELECT 1 FROM moderation_flag WHERE id = ${flagId} AND status = 'open' AND decision = ${decision} AND decided_at = ${at})`;
}

/**
 * The columns a block sets on the book: `provenanceAfterBlock` (reviewRules.ts)
 * written in SQL, so it holds against the hold as it is at write time. The
 * table-driven test in staffReview.authz.test.ts checks the two agree.
 */
function blockHold(staffId: string, now: Date, twoReviewers: boolean) {
  return {
    reviewHold: "blocked" as const,
    reviewHoldAt: sql`CASE WHEN ${book.reviewHold} = 'blocked' THEN ${book.reviewHoldAt} ELSE ${now.getTime()} END`,
    // The first blocker stays, unless this block brings in the child-safety
    // mark: then this reviewer is the one who reviewed the safety flag, and a
    // different reviewer must lift it (Codex, PR #45).
    // The first blocker stays; a hold the job set, or one without a blocker,
    // becomes this blocker's; a block that brings in the two-reviewer mark
    // makes this reviewer the setter.
    reviewHoldBy: sql`CASE WHEN ${book.reviewHold} = 'blocked' AND ${book.reviewHoldBy} IS NOT NULL AND ${book.reviewHoldBy} <> ${jobReviewer}
        ${twoReviewers ? sql`AND ${book.reviewHoldTwoReviewers}` : sql``}
      THEN ${book.reviewHoldBy} ELSE ${staffId} END`,
    // Never dropped while a hold is on.
    reviewHoldTwoReviewers: sql`(${book.reviewHoldTwoReviewers} OR ${twoReviewers ? 1 : 0})`,
  };
}

async function decideBook(
  ctx: AccessContext,
  decision: z.infer<typeof bookDecisionSchema>,
  ref: ReviewItemRef,
  bookId: string,
  familyId: string,
  staffId: string,
  now: Date,
): Promise<ReviewOutcome> {
  const [row] = await ctx.db
    .select({ hold: book.reviewHold, heldSince: book.reviewHoldAt, heldBy: book.reviewHoldBy, twoReviewers: book.reviewHoldTwoReviewers })
    .from(book)
    .where(eq(book.id, bookId));
  if (!row) throw new Error("Book disappeared after authorization");
  const metadata = { reasonCode: decision.reasonCode, bookId, hold: row.hold };

  if (decision.decision === "approve") {
    if (row.hold === null) throw new ReviewNotAllowedError("not_held");
    const hold = row.hold;
    // Who may lift a hold: reviewRules.ts (one rule for every path).
    const refused = clearRefusal(holdProvenance({ hold, heldBy: row.heldBy, twoReviewers: row.twoReviewers }), staffId);
    if (refused !== null) throw new ReviewNotAllowedError(refused);
    // Lifting a hold accepts the book's words as they are now, so it is bound
    // to the revisions the reviewer read: any change since refuses it. The
    // words that still trip the filter get a resolved reviewer decision in the
    // same batch, so the release gate's re-scan doesn't raise them again
    // (storyText.ts keeps a decision while the words are unchanged). Without
    // it, a backstop hold's deleted flags would come straight back (Codex, PR #45).
    const texts = (await loadBookTexts(ctx, bookId)).filter((t) => t.field !== "suggestion");
    if (texts.some((t) => decision.revisions[revisionKey(t)] !== t.revision)) throw new ReviewNotAllowedError("content_changed");
    const unchanged = texts.length === 0 ? sql`1` : sql.join(texts.map((t) => stillAtRevision(bookId, t)), sql` AND `);
    const at = now.getTime();
    const auditId = crypto.randomUUID();
    const resolver = staffResolver(staffId);
    const records = texts.flatMap((t) =>
      [...scanStoryText(t.text ?? "")].map((category) =>
        // insert().select() lists every column in schema order (schema/safety.ts). IDs, codes and times only.
        ctx.db.insert(moderationFlag).select(sql`
          SELECT ${crypto.randomUUID()}, ${familyId}, ${bookId}, ${t.pageId}, NULL,
            'text_filter', ${category}, NULL, ${t.field}, 'resolved', ${resolver}, ${at}, ${at}, 'approved', NULL, NULL, ${at}, NULL, NULL, NULL
          WHERE EXISTS (SELECT 1 FROM audit_log WHERE id = ${auditId}) AND ${stillAtRevision(bookId, t)}`),
      ),
    );
    const [updated] = await ctx.db.batch([
      ctx.db
        .update(book)
        .set({ reviewHold: null, reviewHoldAt: null, reviewHoldBy: null, reviewHoldTwoReviewers: false })
        .where(
          and(
            eq(book.id, bookId),
            eq(book.reviewHold, hold),
            // Re-checked in the write: a child-safety block set in between by this reviewer still needs someone else.
            // clearRefusal re-checked in the write, against the hold as it is now.
            sql`(NOT ${book.reviewHoldTwoReviewers} OR (${book.reviewHoldBy} IS NOT NULL AND ${book.reviewHoldBy} <> ${jobReviewer} AND ${book.reviewHoldBy} <> ${staffId}))`,
            unchanged,
          ),
        )
        .returning({ id: book.id }),
      decisionAudit(ctx, staffId, familyId, ref, "approve", metadata, at, sql`EXISTS (SELECT 1 FROM book WHERE id = ${bookId} AND review_hold IS NULL)`, auditId),
      ...records,
    ]);
    if (updated.length === 0) {
      const [still] = await ctx.db.select({ hold: book.reviewHold }).from(book).where(eq(book.id, bookId));
      if (still?.hold === null || still === undefined) throw new ReviewNotAllowedError("not_held");
      const now2 = await loadBookTexts(ctx, bookId);
      const changed = now2.some((t) => t.field !== "suggestion" && decision.revisions[revisionKey(t)] !== t.revision);
      throw new ReviewNotAllowedError(changed ? "content_changed" : "second_reviewer_required");
    }
    const msToResolve = row.heldSince === null ? 0 : Math.max(0, now.getTime() - row.heldSince.getTime());
    return { resolved: { item: "book_hold", source: hold, category: null, decision: "approve", msToResolve } };
  }

  if (decision.decision === "escalate") {
    if (row.hold === null) throw new ReviewNotAllowedError("not_held");
    const refused = escalateRefusal({ hold: row.hold, heldBy: row.heldBy, twoReviewers: row.twoReviewers });
    if (refused !== null) throw new ReviewNotAllowedError(refused);
    const [updated] = await ctx.db.batch([
      ctx.db
        .update(book)
        .set({ reviewHoldBy: staffId })
        .where(and(eq(book.id, bookId), isNotNull(book.reviewHold), eq(book.reviewHoldTwoReviewers, true), eq(book.reviewHoldBy, jobReviewer)))
        .returning({ id: book.id }),
      decisionAudit(ctx, staffId, familyId, ref, "escalate", metadata, now.getTime(), sql`EXISTS (SELECT 1 FROM book WHERE id = ${bookId} AND review_hold_by = ${staffId})`),
    ]);
    if (updated.length === 0) throw new ReviewNotAllowedError("already_escalated");
    return { resolved: null };
  }

  const at = now.getTime();
  const landed = sql`EXISTS (SELECT 1 FROM book WHERE id = ${bookId} AND review_hold = 'blocked')`;
  await ctx.db.batch([
    ctx.db.update(book).set(blockHold(staffId, now, false)).where(eq(book.id, bookId)),
    decisionAudit(ctx, staffId, familyId, ref, "block", metadata, at, landed),
    unapprove(ctx, bookId, landed),
  ]);
  return { resolved: null };
}
