import { and, asc, eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { asset, auditLog, book, childProfile, family, mediaDeletion, moderationFlag, paperDrawing, retentionWarning } from "../../schema";
import { authorize } from "../authorize";
import { childDeletionStatements, notOnLegalHold } from "../childDeletion";
import { isGranted } from "../consent/writes";
import type { AccessContext } from "../context";
import { AccessDeniedError } from "../errors";
import { loadFamilyScope } from "../loaders";
import type { MediaBucket } from "../media/context";
import { purgeQueuedMedia, queueAssetMedia } from "../media/purge";
import { jobReviewer, twoReviewerCategories } from "../reviewRules";
import { cutoffs, hasChildDataOrBooks, lastGrownUpActivity, nightlyLimit, retentionJobActorId } from "./shared";

// The retention deletions (SS-115), run nightly by the retention job. Each
// deletion is one D1 batch whose every statement re-checks its condition in
// SQL when the batch runs (still due, still warned long enough, no legal
// hold), so a draft edited or a parent signing in at the last moment wins,
// and running a rule twice deletes nothing more. R2 objects are queued in the
// same batch (media_deletion) and deleted straight after; anything R2 refuses
// stays queued for the deleted-media rule. Every rule throws on a D1 error,
// so the sweep fails, retries and alerts. Families on legal hold are skipped
// and counted.

export interface RetentionPurgeResult {
  /** Rows deleted: books, files, flags or child profiles, depending on the rule. */
  readonly deleted: number;
  /** Due, but the family is on legal hold: kept, and checked again the next night. */
  readonly held: number;
  /** Files whose R2 objects are left for the deleted-media rule. */
  readonly filesPending: number;
}

async function authorizePurge(ctx: AccessContext, familyId: string, targetType: string, targetId: string | null): Promise<void> {
  const scope = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "retention.purgeFamilyData", { type: "family", family: scope }, { type: targetType, id: targetId });
}

async function heldCount(ctx: AccessContext, candidates: SQL): Promise<number> {
  const row = await ctx.db.get<{ n: number } | undefined>(sql`SELECT count(*) AS n FROM (${candidates}) AS due WHERE due.held`);
  return Number(row?.n ?? 0);
}

/**
 * Raw uploads (photos of paper drawings): deleted once their `delete_after`
 * has passed (processing sets it to 24 hours after it finishes or fails),
 * or, if processing never set one, `rawUploadUnprocessedDays` after upload,
 * counted as failed processing. Rows and R2 objects. Retention job only.
 */
export async function purgeRawUploads(ctx: AccessContext, bucket: MediaBucket, now: number = Date.now()): Promise<RetentionPurgeResult> {
  const c = cutoffs(now);
  const due = sql`${asset.kind} = 'upload' AND (${asset.deleteAfter} <= ${now} OR (${asset.deleteAfter} IS NULL AND ${asset.createdAt} <= ${c.rawUploadUnprocessedBy}))`;
  const held = await heldCount(ctx, sql`SELECT f.legal_hold AS held FROM asset JOIN family f ON f.id = asset.family_id WHERE ${due}`);
  const families = await ctx.db
    .selectDistinct({ familyId: asset.familyId })
    .from(asset)
    .innerJoin(family, eq(family.id, asset.familyId))
    .where(sql`${due} AND NOT ${family.legalHold}`)
    .limit(nightlyLimit);
  let deleted = 0;
  let filesPending = 0;
  for (const { familyId } of families) {
    await authorizePurge(ctx, familyId, "asset", null);
    const condition = sql`asset.family_id = ${familyId} AND ${due} AND ${notOnLegalHold(familyId)}`;
    const requestId = crypto.randomUUID();
    const [, removed] = await ctx.db.batch([
      queueAssetMedia(ctx.db, requestId, condition),
      ctx.db.delete(asset).where(condition).returning({ id: asset.id }),
      // SS-74: a paper drawing whose photo never got processed has nothing left once its raw upload goes.
      ctx.db.delete(paperDrawing).where(
        sql`${paperDrawing.familyId} = ${familyId} AND ${paperDrawing.rawAssetId} IS NULL AND ${paperDrawing.originalAssetId} IS NULL AND ${notOnLegalHold(familyId)}`,
      ),
    ]);
    deleted += removed.length;
    filesPending += await purgeQueuedMedia(ctx.db, bucket, requestId);
  }
  return { deleted, held, filesPending };
}

/**
 * Drafts nobody has edited for `untouchedDraftDays` (12 months), whose
 * warning was recorded at least `minimumWarningDays` before and after the
 * last edit: the book with its pages, files (R2 included) and AI-use log.
 * Retention job only.
 */
export async function purgeUntouchedDrafts(ctx: AccessContext, bucket: MediaBucket, now: number = Date.now()): Promise<RetentionPurgeResult> {
  const c = cutoffs(now);
  const dueBook = (bookId: SQL) => sql`EXISTS (SELECT 1 FROM book b WHERE b.id = ${bookId} AND b.status = 'draft' AND b.last_edited_at <= ${c.draftDeleteBy}
    AND EXISTS (SELECT 1 FROM retention_warning w WHERE w.book_id = b.id AND w.recorded_at > b.last_edited_at AND w.recorded_at <= ${c.warnedBy})
    AND NOT EXISTS (SELECT 1 FROM retention_warning w WHERE w.book_id = b.id AND w.recorded_at > b.last_edited_at AND w.deletes_after > ${now}))`;
  const held = await heldCount(ctx, sql`SELECT f.legal_hold AS held FROM book JOIN family f ON f.id = book.family_id WHERE ${dueBook(sql`book.id`)}`);
  const books = await ctx.db
    .select({ id: book.id, familyId: book.familyId })
    .from(book)
    .innerJoin(family, eq(family.id, book.familyId))
    .where(sql`${dueBook(sql`${book.id}`)} AND NOT ${family.legalHold}`)
    .orderBy(asc(book.lastEditedAt))
    .limit(nightlyLimit);
  let deleted = 0;
  let filesPending = 0;
  for (const row of books) {
    await authorizePurge(ctx, row.familyId, "book", row.id);
    const guard = sql`${dueBook(sql`${row.id}`)} AND ${notOnLegalHold(row.familyId)}`;
    const assets = sql`asset.book_id = ${row.id} AND ${guard}`;
    const requestId = crypto.randomUUID();
    const result = await ctx.db.batch([
      // insert().select() lists every column in schema order (schema/safety.ts). IDs and counts only.
      ctx.db.insert(auditLog).select(sql`
        SELECT ${crypto.randomUUID()}, ${now}, ${row.familyId}, 'system', ${retentionJobActorId}, 'book.deleted_untouched', 'book', ${row.id},
          json_object('files', (SELECT count(*) FROM asset WHERE asset.book_id = ${row.id}))
        WHERE ${guard}`),
      queueAssetMedia(ctx.db, requestId, assets),
      ctx.db.delete(asset).where(assets),
      ctx.db.delete(book).where(and(eq(book.id, row.id), guard)).returning({ id: book.id }),
    ]);
    deleted += result[3].length;
    filesPending += await purgeQueuedMedia(ctx.db, bucket, requestId);
  }
  return { deleted, held, filesPending };
}

/**
 * Families with no grown-up sign-in for `inactiveAccountDays` (24 months),
 * warned at least `minimumWarningDays` before (and after their last sign-in):
 * every child profile with their pages and files, and every book of the
 * family with its files (R2 included). The parent account, consent records
 * and audit log stay (retention schedule). `deleted` counts child profiles.
 * Retention job only.
 */
export async function purgeInactiveAccounts(ctx: AccessContext, bucket: MediaBucket, now: number = Date.now()): Promise<RetentionPurgeResult & { readonly families: number }> {
  const c = cutoffs(now);
  // Warned long enough, and no current warning promises a later date (a late
  // final warning moves the deletion back to what it told the parent).
  const dueFamily = (familyId: SQL) => sql`${lastGrownUpActivity(familyId)} <= ${c.accountDeleteBy} AND ${hasChildDataOrBooks(familyId)}
    AND EXISTS (SELECT 1 FROM retention_warning w WHERE w.family_id = ${familyId} AND w.kind = 'inactive_account'
      AND w.recorded_at > ${lastGrownUpActivity(familyId)} AND w.recorded_at <= ${c.warnedBy})
    AND NOT EXISTS (SELECT 1 FROM retention_warning w WHERE w.family_id = ${familyId} AND w.kind = 'inactive_account'
      AND w.recorded_at > ${lastGrownUpActivity(familyId)} AND w.deletes_after > ${now})`;
  const held = await heldCount(ctx, sql`SELECT f.legal_hold AS held FROM family f WHERE ${dueFamily(sql`f.id`)}`);
  const due = await ctx.db
    .select({ id: family.id })
    .from(family)
    .where(sql`${dueFamily(sql`${family.id}`)} AND NOT ${family.legalHold}`)
    .limit(nightlyLimit);
  let families = 0;
  let deleted = 0;
  let filesPending = 0;
  for (const { id: familyId } of due) {
    await authorizePurge(ctx, familyId, "family", familyId);
    const guard = sql`${dueFamily(sql`${familyId}`)} AND ${notOnLegalHold(familyId)}`;
    const kids = await ctx.db.select({ id: childProfile.id }).from(childProfile).where(eq(childProfile.familyId, familyId));
    const requestId = crypto.randomUUID();
    const children = kids.flatMap((kid) =>
      childDeletionStatements(ctx.db, {
        familyId,
        childProfileId: kid.id,
        requestId,
        auditId: crypto.randomUUID(),
        actor: { type: "system", id: retentionJobActorId },
        reason: "account_inactive",
        guard,
      }),
    );
    const familyAssets = sql`asset.family_id = ${familyId} AND ${guard}`;
    const audit = ctx.db.insert(auditLog).select(sql`
      SELECT ${crypto.randomUUID()}, ${now}, ${familyId}, 'system', ${retentionJobActorId}, 'child_data.deleted_inactive', 'family', ${familyId},
        json_object('children', ${kids.length}, 'books', (SELECT count(*) FROM book WHERE family_id = ${familyId}))
      WHERE ${guard}`);
    // The family's books and files last: the child statements' guard needs them to tell the family still has data.
    const rest = [
      queueAssetMedia(ctx.db, requestId, familyAssets),
      ctx.db.delete(asset).where(familyAssets),
      ctx.db.delete(book).where(and(eq(book.familyId, familyId), guard)),
    ] as const;
    // The warnings go once the data is gone (no guard left to satisfy then).
    const warnings = ctx.db
      .delete(retentionWarning)
      .where(and(eq(retentionWarning.familyId, familyId), sql`NOT ${hasChildDataOrBooks(sql`${familyId}`)}`));
    await ctx.db.batch([audit, ...children, ...rest, warnings]);
    const [left] = await ctx.db.select({ n: sql<number>`count(*)` }).from(childProfile).where(eq(childProfile.familyId, familyId));
    filesPending += await purgeQueuedMedia(ctx.db, bucket, requestId);
    if (Number(left?.n ?? 0) > 0) continue;
    families++;
    deleted += kids.length;
  }
  return { families, deleted, held, filesPending };
}

/**
 * Narration recordings of families whose `narration` consent isn't granted
 * now: deleted at the next nightly sweep, within the posted 7 days of the
 * toggle going off. The retention job only (`retention.purgeNarration`,
 * refused while narration is on).
 */
export async function purgeNarrationOff(ctx: AccessContext, bucket: MediaBucket): Promise<RetentionPurgeResult> {
  const due = sql`${asset.kind} = 'narration' AND NOT COALESCE(${isGrantedOf(sql`${asset.familyId}`)}, 0)`;
  const held = await heldCount(ctx, sql`SELECT f.legal_hold AS held FROM asset JOIN family f ON f.id = asset.family_id WHERE ${due}`);
  const families = await ctx.db
    .selectDistinct({ familyId: asset.familyId })
    .from(asset)
    .innerJoin(family, eq(family.id, asset.familyId))
    .where(sql`${due} AND NOT ${family.legalHold}`)
    .limit(nightlyLimit);
  let deleted = 0;
  let filesPending = 0;
  for (const { familyId } of families) {
    const scope = await loadFamilyScope(ctx.db, familyId);
    try {
      await authorize(ctx, "retention.purgeNarration", { type: "family", family: scope }, { type: "asset", id: null });
    } catch (error) {
      // Turned back on since the query: keep the recordings.
      if (error instanceof AccessDeniedError && error.reason === "consent_granted") continue;
      throw error;
    }
    const condition = sql`asset.family_id = ${familyId} AND asset.kind = 'narration' AND NOT COALESCE(${isGranted(familyId, "narration")}, 0) AND ${notOnLegalHold(familyId)}`;
    const requestId = crypto.randomUUID();
    const [, removed] = await ctx.db.batch([queueAssetMedia(ctx.db, requestId, condition), ctx.db.delete(asset).where(condition).returning({ id: asset.id })]);
    deleted += removed.length;
    filesPending += await purgeQueuedMedia(ctx.db, bucket, requestId);
  }
  return { deleted, held, filesPending };
}

/** SQL: the family's latest `narration` consent row is a grant (for a family ID column). */
function isGrantedOf(familyId: SQL): SQL {
  return sql`((SELECT action FROM consent_record WHERE family_id = ${familyId} AND child_profile_id IS NULL AND purpose = 'narration'
    ORDER BY recorded_at DESC, rowid DESC LIMIT 1) = 'granted')`;
}

/**
 * Moderation flags resolved (or dismissed) more than `moderationFlagDays`
 * (12 months) ago, and, as a backstop, flags never resolved more than
 * `moderationFlagUnresolvedDays` (24 months) after they were raised. IDs
 * only, no content. Retention job only.
 *
 * An unresolved flag that holds its book (any source except AI output) still
 * means nobody has reviewed the book. So in the same batch as the deletion,
 * the book gets a `needs_review` hold (SS-110): the release gate keeps
 * refusing it, and only a reviewer clears the hold. The hold is a marker on
 * the book (no content) and goes with the book.
 */
export async function purgeResolvedModerationFlags(ctx: AccessContext, now: number = Date.now()): Promise<RetentionPurgeResult> {
  const c = cutoffs(now);
  const due = sql`((${moderationFlag.status} <> 'open' AND ${moderationFlag.resolvedAt} <= ${c.moderationFlagBy})
    OR (${moderationFlag.resolvedAt} IS NULL AND ${moderationFlag.createdAt} <= ${c.unresolvedFlagBy}))`;
  const held = await heldCount(ctx, sql`SELECT f.legal_hold AS held FROM moderation_flag JOIN family f ON f.id = moderation_flag.family_id WHERE ${due}`);
  const families = await ctx.db
    .selectDistinct({ familyId: moderationFlag.familyId })
    .from(moderationFlag)
    .innerJoin(family, eq(family.id, moderationFlag.familyId))
    .where(sql`${due} AND NOT ${family.legalHold}`)
    .limit(nightlyLimit);
  let deleted = 0;
  for (const { familyId } of families) {
    await authorizePurge(ctx, familyId, "moderation_flag", null);
    const safetyFlag = sql`EXISTS (SELECT 1 FROM moderation_flag f
      WHERE ${unresolvedFlagOfBook(familyId, c.unresolvedFlagBy)}
        AND (f.category IN (${sql.join(twoReviewerCategories.map((cat) => sql`${cat}`), sql`, `)}) OR f.escalated_by IS NOT NULL))`;
    // The holds below are `provenanceAfterBackstop` (reviewRules.ts) written
    // in SQL; the table-driven test in staffReview.authz.test.ts checks they agree.
    const [, , removed] = await ctx.db.batch([
      // A book already held for another reason keeps its hold, but an
      // unreviewed child-safety or escalated flag deleted now adds the two-reviewer mark
      // and hands the hold back to the job: a reviewer escalates it and a
      // different one lifts it (Codex, PR #45). Runs before the new holds
      // below, which carry the mark themselves.
      ctx.db
        .update(book)
        .set({ reviewHoldTwoReviewers: true, reviewHoldBy: jobReviewer })
        .where(and(eq(book.familyId, familyId), isNotNull(book.reviewHold), eq(book.reviewHoldTwoReviewers, false), notOnLegalHold(familyId), safetyFlag)),
      ctx.db
        .update(book)
        .set({
          reviewHold: "needs_review",
          reviewHoldAt: new Date(now),
          reviewHoldBy: jobReviewer,
          // A child-safety or escalated flag nobody resolved keeps the second-reviewer rule on the hold (SS-109, staffReview.ts).
          reviewHoldTwoReviewers: safetyFlag,
        })
        .where(
          and(
            eq(book.familyId, familyId),
            isNull(book.reviewHold),
            notOnLegalHold(familyId),
            sql`EXISTS (SELECT 1 FROM moderation_flag f WHERE ${unresolvedFlagOfBook(familyId, c.unresolvedFlagBy)})`,
          ),
        ),
      ctx.db
        .delete(moderationFlag)
        .where(and(eq(moderationFlag.familyId, familyId), due, notOnLegalHold(familyId)))
        .returning({ id: moderationFlag.id }),
    ]);
    deleted += removed.length;
  }
  return { deleted, held, filesPending: 0 };
}

/**
 * SQL, inside `FROM moderation_flag f`: f is an unresolved flag past the
 * backstop that holds the book being updated (any source but AI output), on
 * the book itself, one of its pages or one of its assets.
 */
function unresolvedFlagOfBook(familyId: string, unresolvedBy: number): SQL {
  return sql`f.family_id = ${familyId} AND f.status = 'open' AND f.source <> 'ai_output'
    AND f.resolved_at IS NULL AND f.created_at <= ${unresolvedBy}
    AND coalesce(f.book_id,
      (SELECT p.book_id FROM page p WHERE p.id = f.page_id),
      (SELECT a.book_id FROM asset a WHERE a.id = f.asset_id)) = ${book.id}`;
}

export interface DeletionWindowStatus {
  /** R2 objects still queued for deletion past the posted target (7 days), not on legal hold. */
  readonly overdue: number;
  /** All R2 objects still queued. */
  readonly queued: number;
}

/**
 * How far behind the deletion of deleted files is (SS-115): a parent's
 * deletion removes the rows at once and the files straight after; what R2
 * refused waits in the queue. The posted window is 30 days, the target 7.
 * The retention job alerts on anything past the target. `media.purge`.
 */
export async function checkDeletionWindow(ctx: AccessContext, now: number = Date.now()): Promise<DeletionWindowStatus> {
  await authorize(ctx, "media.purge", { type: "database" }, { type: "media_deletion", id: null });
  const c = cutoffs(now);
  const [row] = await ctx.db
    .select({
      queued: sql<number>`count(*)`,
      overdue: sql<number>`sum(CASE WHEN ${mediaDeletion.requestedAt} <= ${c.deletionTargetBy}
        AND NOT EXISTS (SELECT 1 FROM family f WHERE f.id = ${mediaDeletion.familyId} AND f.legal_hold) THEN 1 ELSE 0 END)`,
    })
    .from(mediaDeletion);
  return { queued: Number(row?.queued ?? 0), overdue: Number(row?.overdue ?? 0) };
}
