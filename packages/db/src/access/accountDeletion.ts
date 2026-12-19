import { daysToMs, retentionPeriods } from "@storybook-studio/policy";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import {
  accountDeletion,
  address,
  aiQuotaWindow,
  voiceQuotaWindow,
  aiUseLog,
  aiVersion,
  asset,
  auditLog,
  authVerification,
  book,
  childProfile,
  childSession,
  consentRecord,
  family,
  grownUpUnlock,
  moderationFlag,
  order,
  parentUser,
  retentionWarning,
  withdrawalDeletion,
} from "../schema";
import type { ParentAuth } from "./auth/parentAuth";
import { resolveSession } from "./auth/session";
import { authorize } from "./authorize";
import { childDeletionStatements, isOnLegalHold, notOnLegalHold } from "./childDeletion";
import type { AccessContext } from "./context";
import type { Database } from "./db";
import { AccessDeniedError, InvalidInputError } from "./errors";
import { closingConsentRevocations } from "./consent/writes";
import { checkAccountPassword } from "./grownUpPin";
import { loadFamilyScope } from "./loaders";
import type { MediaBucket } from "./media/context";
import { dataExportDeletionStatements } from "./dataExport/store";
import { emailContactDeletionStatement } from "./emailContacts";
import { waitlistDeletionStatement } from "./waitlist/waitlist";
import { purgeQueuedMedia, queueAssetMedia } from "./media/purge";
import { nightlyLimit, retentionJobActorId } from "./retention/shared";

// Deleting the whole family account from the privacy dashboard (SS-165).
// COPPA §312.6(a)(2): a parent may direct us to delete their children's
// information; closing the account deletes everything of the family, apart
// from the few records the retention schedule says a closed account keeps
// (packages/policy `accountDeletionKeeps`: consent records and the audit log
// for 3 years, order records for 7). No grace period (`accountDeletionGraceDays`,
// interim, pending attorney review). See docs/privacy-dashboard.md.
//
// How it stays safe and resumable:
// 1. The request is written first, on its own (`account_deletion`, pending),
//    so it outlives a failure part way and a legal hold.
// 2. One D1 batch then deletes every row, child by child through the same
//    statements as a child's own deletion (childDeletion.ts), and queues every
//    R2 key in `media_deletion` in that batch, so no file is ever orphaned:
//    the rows and the queue land together or not at all. Every statement
//    re-checks, when the batch runs, that the request is still pending and the
//    family isn't on legal hold; the request is marked completed last.
// 3. The request then deletes the R2 objects; what R2 refuses stays queued for
//    the nightly `deleted-media` rule.
// 4. A request left pending (a hold, or a failure in 2) is finished by the
//    nightly `account-deletions` rule, which runs right after the legal-hold
//    expiry rule, so a hold that ends tonight releases the deletion tonight.
// 5. The family row stays as the closed account's anchor for what it keeps,
//    with no personal information on it; the `closed-accounts` rule deletes
//    the kept records when their periods run out, then the row.

/** The request is still pending: SQL every statement of the deletion batch checks. */
function stillPending(requestId: string): SQL {
  return sql`EXISTS (SELECT 1 FROM account_deletion WHERE id = ${requestId} AND status = 'pending')`;
}

/** SQL: the IDs of the family's parent accounts. */
function familyParents(familyId: string): SQL {
  return sql`(SELECT id FROM parent_user WHERE family_id = ${familyId})`;
}

interface AccountDeletionRun {
  readonly familyId: string;
  readonly requestId: string;
  readonly actor: { readonly type: "parent" | "system"; readonly id: string | null };
}

/** What deleting the account removed. Counts only. */
export interface AccountDeletionCounts {
  readonly children: number;
  readonly books: number;
  readonly files: number;
  /** Files whose R2 objects couldn't be deleted straight away: the nightly retention job deletes them. */
  readonly filesPending: number;
}

/**
 * The statements that delete everything of the family except what a closed
 * account keeps, in order, for one `db.batch`. Internal: callers authorize
 * and check the hold first.
 *
 * - The `account.deleted` audit row first, so its counts see the rows (IDs and
 *   counts only: no name, email or child).
 * - A `revoked` consent row for every family-wide purpose still granted
 *   (consent/writes.ts), so consent ends atomically with the account.
 * - Each child through `childDeletionStatements` (reason `account_deleted`):
 *   their pages, books, files (R2 keys queued), consents, sign-in attempts,
 *   with a `child_profile.deleted` row each, as a backup restore replays.
 *   Then every child profile still in the family when the batch runs (one
 *   created after the snapshot), with its own audit row.
 * - Every other file of the family (R2 keys queued in the same batch) and
 *   every remaining book, with what cascades from it (pages, story plans,
 *   covers, versions, AI-use log, AI versions, flags and warnings on it).
 * - The family's other data: moderation flags, retention warnings, withdrawal
 *   schedules, AI rate-limit windows, kid-mode and grown-up unlocks, addresses.
 * - The parents' addresses at the email provider marked for deletion
 *   (`email_contact`, SS-180): the nightly rule deletes the Plunk contacts.
 * - The parents' verification tokens, then the parent accounts, whose cascade
 *   takes their sessions, credentials and PIN attempts (and their co-author
 *   rows on other families' books: their pages there stay, without a credit).
 * - The request marked completed, last: every statement above needs it pending.
 *
 * Kept, by design (`accountDeletionKeeps`): consent records, ending in the
 * revocations above (the parent's ID on them is nulled), the audit log, orders (the placing parent and the
 * shipping address are nulled), legal holds, the media deletion queue.
 */
function accountDeletionStatements(db: Database, run: AccountDeletionRun, kids: readonly string[], mediaRequestId: string, auditId: string, now: number) {
  const { familyId, requestId } = run;
  const guard = sql`${stillPending(requestId)} AND ${notOnLegalHold(familyId)}`;
  const audit = db.insert(auditLog).select(sql`
    SELECT ${auditId}, ${now}, ${familyId}, ${run.actor.type}, ${run.actor.id}, 'account.deleted', 'account_deletion', ${requestId},
      json_object(
        'children', (SELECT count(*) FROM child_profile WHERE family_id = ${familyId}),
        'books', (SELECT count(*) FROM book WHERE family_id = ${familyId}),
        'files', (SELECT count(*) FROM asset WHERE family_id = ${familyId}),
        'parents', (SELECT count(*) FROM parent_user WHERE family_id = ${familyId}))
    WHERE ${guard}`);
  const children = kids.flatMap((childProfileId) =>
    childDeletionStatements(db, {
      familyId,
      childProfileId,
      requestId: mediaRequestId,
      auditId: crypto.randomUUID(),
      actor: run.actor,
      reason: "account_deleted",
      guard,
    }),
  );
  const familyAssets = sql`asset.family_id = ${familyId} AND ${guard}`;
  const parents = familyParents(familyId);
  // Any child profile the snapshot above missed (created between it and this
  // batch): selected when the batch runs, each with its own audit row (IDs
  // only). Their files and books go with the family's below.
  const lateChildAudits = db.insert(auditLog).select(sql`
    SELECT lower(hex(randomblob(16))), ${now}, ${familyId}, ${run.actor.type}, ${run.actor.id}, 'child_profile.deleted', 'child_profile', c.id,
      json_object('reason', 'account_deleted')
    FROM child_profile c WHERE c.family_id = ${familyId} AND ${guard}`);
  return [
    audit,
    // Consent ends with the account, at batch time: any write still in flight
    // that re-checks VPC in SQL (a child profile being created) writes nothing.
    ...closingConsentRevocations(db, familyId, run.actor, guard),
    ...children,
    lateChildAudits,
    db.delete(childProfile).where(and(eq(childProfile.familyId, familyId), guard)),
    queueAssetMedia(db, mediaRequestId, familyAssets),
    db.delete(asset).where(familyAssets),
    // The download ZIPs (SS-166), also when the family has no child left.
    ...dataExportDeletionStatements(db, familyId, mediaRequestId, guard),
    db.delete(book).where(and(eq(book.familyId, familyId), guard)),
    db.delete(aiUseLog).where(and(eq(aiUseLog.familyId, familyId), guard)),
    db.delete(aiVersion).where(and(eq(aiVersion.familyId, familyId), guard)),
    db.delete(moderationFlag).where(and(eq(moderationFlag.familyId, familyId), guard)),
    db.delete(retentionWarning).where(and(eq(retentionWarning.familyId, familyId), guard)),
    db.delete(withdrawalDeletion).where(and(eq(withdrawalDeletion.familyId, familyId), guard)),
    db.delete(aiQuotaWindow).where(and(eq(aiQuotaWindow.familyId, familyId), guard)),
    db.delete(voiceQuotaWindow).where(and(eq(voiceQuotaWindow.familyId, familyId), guard)),
    db.delete(childSession).where(and(eq(childSession.familyId, familyId), guard)),
    db.delete(grownUpUnlock).where(and(eq(grownUpUnlock.familyId, familyId), guard)),
    db.delete(address).where(and(eq(address.familyId, familyId), guard)),
    // SS-180: the parents' contacts at the email provider (Plunk) go too:
    // marked here, before the parent rows, and deleted through Plunk's API by
    // the nightly `email-contacts` rule, with retries and an alert.
    emailContactDeletionStatement(db, familyId, guard, now),
    // SS-45: a parent who deletes everything also leaves the waitlist.
    waitlistDeletionStatement(db, familyId, guard),
    db
      .delete(authVerification)
      .where(
        sql`(${authVerification.value} IN ${parents} OR ${authVerification.identifier} IN (SELECT email FROM parent_user WHERE family_id = ${familyId})) AND ${guard}`,
      ),
    db.delete(parentUser).where(and(eq(parentUser.familyId, familyId), guard)),
    db
      .update(accountDeletion)
      .set({ status: "completed", completedAt: new Date(now) })
      .where(and(eq(accountDeletion.id, requestId), eq(accountDeletion.status, "pending"), notOnLegalHold(familyId))),
  ] as const;
}

/**
 * Run a pending account deletion: the batch, then the R2 objects. Null if it
 * didn't complete (a hold set, or the request finished elsewhere, between the
 * check and the batch). Throws on a D1 error, leaving the request pending for
 * the nightly rule. Internal: callers authorize and check the hold first.
 */
async function runAccountDeletion(db: Database, bucket: MediaBucket, run: AccountDeletionRun): Promise<AccountDeletionCounts | null> {
  const kids = await db.select({ id: childProfile.id }).from(childProfile).where(eq(childProfile.familyId, run.familyId));
  const mediaRequestId = crypto.randomUUID();
  const auditId = crypto.randomUUID();
  await db.batch(accountDeletionStatements(db, run, kids.map((k) => k.id), mediaRequestId, auditId, Date.now()));
  // The R2 objects, also when the batch wrote nothing: a retried request purges what an earlier try queued.
  const filesPending = await purgeQueuedMedia(db, bucket, mediaRequestId);
  const [written] = await db.select({ metadata: auditLog.metadata }).from(auditLog).where(eq(auditLog.id, auditId));
  if (!written) return null;
  const counts = written.metadata ?? {};
  return { children: Number(counts.children ?? 0), books: Number(counts.books ?? 0), files: Number(counts.files ?? 0), filesPending };
}

export type AccountDeletionResult =
  | ({ readonly status: "deleted" } & AccountDeletionCounts)
  /** The family is on legal hold: nothing deleted, the request is recorded and runs when the hold ends. Show only a generic message. */
  | { readonly status: "held" }
  | { readonly status: "wrong_password" }
  | { readonly status: "rate_limited" };

export interface AccountDeletionInput {
  /** The account password, checked by Better Auth. Never stored, returned or logged. */
  readonly password: string;
}

/**
 * Delete the signed-in parent's whole family account (SS-165): every child's
 * data (R2 objects included), every book, the parent accounts, their
 * sessions and credentials, and the rest of the family's data, keeping only
 * what `accountDeletionKeeps` lists. Steps:
 *
 * 1. A verified parent session not in kid mode (`AccessDeniedError("not_found")`
 *    otherwise), authorized for `family.delete`: own family, the grown-up PIN
 *    unlocked on this session. Open without VPC: a parent can always delete.
 * 2. The account password, rate-limited and locked out like the PIN.
 * 3. The request is recorded (`account_deletion`, pending) with an
 *    `account.deletion_requested` audit row (IDs only).
 * 4. On legal hold: `held`, nothing deleted; the nightly rule runs the request
 *    once the hold ends. The parent is never told why.
 * 5. Otherwise the deletion runs at once (see `accountDeletionStatements`).
 *    The parent's sessions are gone afterwards, so the browser is signed out.
 */
export async function deleteFamilyAccount(
  auth: ParentAuth,
  db: Database,
  media: { readonly bucket: MediaBucket },
  headers: Headers,
  input: AccountDeletionInput,
): Promise<AccountDeletionResult> {
  const session = await resolveSession(auth, db, headers);
  if (!session || session.kidMode) throw new AccessDeniedError("not_found");
  const { familyId, parentUserId } = session.parent;
  const scope = await loadFamilyScope(db, familyId);
  await authorize({ db, actor: session.parent }, "family.delete", { type: "family", family: scope }, { type: "family", id: familyId });
  if (typeof input.password !== "string" || input.password.length < 1 || input.password.length > 128) throw new InvalidInputError("password");

  const password = await checkAccountPassword(auth, db, session, headers, input.password);
  if (password !== "ok") return { status: password };

  const now = Date.now();
  const id = crypto.randomUUID();
  await db.batch([
    db.insert(auditLog).select(sql`
      SELECT ${crypto.randomUUID()}, ${now}, ${familyId}, 'parent', ${parentUserId}, 'account.deletion_requested', 'account_deletion', ${id}, NULL
      WHERE NOT EXISTS (SELECT 1 FROM account_deletion WHERE family_id = ${familyId})`),
    db.insert(accountDeletion).values({ id, familyId, status: "pending", requestedAt: new Date(now) }).onConflictDoNothing({ target: accountDeletion.familyId }),
  ]);
  // A request already recorded (an earlier try that was held or failed) is the one that runs.
  const [request] = await db.select({ id: accountDeletion.id, status: accountDeletion.status }).from(accountDeletion).where(eq(accountDeletion.familyId, familyId));
  if (!request) throw new Error("account deletion request not recorded");
  if (await isOnLegalHold(db, familyId)) return { status: "held" };
  const counts = await runAccountDeletion(db, media.bucket, { familyId, requestId: request.id, actor: { type: "parent", id: parentUserId } });
  if (!counts) {
    if (await isOnLegalHold(db, familyId)) return { status: "held" };
    // Finished by another request in the meantime (the form sent twice): it's done.
    const [after] = await db.select({ status: accountDeletion.status }).from(accountDeletion).where(eq(accountDeletion.id, request.id));
    if (after?.status === "completed") return { status: "deleted", children: 0, books: 0, files: 0, filesPending: 0 };
    throw new Error("account deletion did not complete");
  }
  return { status: "deleted", ...counts };
}

export interface AccountDeletionResumeResult {
  /** Accounts deleted tonight. */
  readonly deleted: number;
  /** Requests still waiting because the family is on legal hold: checked again the next night. */
  readonly held: number;
  /** Files whose R2 objects are left for the media purge. */
  readonly filesPending: number;
}

/**
 * Finish every pending account deletion whose family isn't on legal hold
 * (SS-165): a request a hold paused, now the hold has ended, or one that
 * failed part way. The retention job only (`retention.deleteAccount`).
 * Throws on a D1 error, so the sweep retries and alerts; accounts already
 * done stay done.
 */
export async function resumeAccountDeletions(ctx: AccessContext, media: { readonly bucket: MediaBucket }): Promise<AccountDeletionResumeResult> {
  const pending = await ctx.db
    .select({ id: accountDeletion.id, familyId: accountDeletion.familyId, held: family.legalHold })
    .from(accountDeletion)
    .innerJoin(family, eq(family.id, accountDeletion.familyId))
    .where(eq(accountDeletion.status, "pending"))
    .orderBy(asc(accountDeletion.requestedAt));
  let deleted = 0;
  let held = 0;
  let filesPending = 0;
  let worked = 0;
  for (const row of pending) {
    if (row.held) {
      held++;
      continue;
    }
    if (worked++ >= nightlyLimit) break;
    const scope = await loadFamilyScope(ctx.db, row.familyId);
    await authorize(ctx, "retention.deleteAccount", { type: "family", family: scope }, { type: "account_deletion", id: row.id });
    const counts = await runAccountDeletion(ctx.db, media.bucket, { familyId: row.familyId, requestId: row.id, actor: { type: "system", id: retentionJobActorId } });
    if (counts) {
      deleted++;
      filesPending += counts.filesPending;
    } else if (await isOnLegalHold(ctx.db, row.familyId)) {
      held++;
    }
  }
  return { deleted, held, filesPending };
}

export interface ClosedAccountPurgeResult {
  /** Kept records deleted tonight: consent records, audit rows and orders. */
  readonly records: number;
  /** Closed accounts whose family row went, with nothing left to keep. */
  readonly families: number;
  /** Closed accounts with something due, but on legal hold: kept. */
  readonly held: number;
}

/**
 * Delete what closed accounts kept once its period has run out (SS-165,
 * `accountDeletionKeeps`): order records `orderRecordDays` (7 years) after
 * each order; consent records and the audit log `closedAccountRecordDays`
 * (3 years) after the account was deleted; then, with nothing left, the
 * family row (its request row cascades). Skips families on legal hold. The
 * retention job only (`retention.purgeClosedAccount`).
 */
export async function purgeClosedAccounts(ctx: AccessContext, now: number = Date.now()): Promise<ClosedAccountPurgeResult> {
  const recordsBy = now - daysToMs(retentionPeriods.closedAccountRecordDays);
  const ordersBy = now - daysToMs(retentionPeriods.orderRecordDays);
  const recordsDue = (familyId: SQL) => sql`EXISTS (SELECT 1 FROM account_deletion d WHERE d.family_id = ${familyId} AND d.status = 'completed' AND d.completed_at <= ${recordsBy})`;
  const ordersDue = (familyId: SQL) => sql`EXISTS (SELECT 1 FROM orders o WHERE o.family_id = ${familyId} AND o.created_at <= ${ordersBy})`;
  const closed = sql`EXISTS (SELECT 1 FROM account_deletion d WHERE d.family_id = ${family.id} AND d.status = 'completed')`;
  // Only accounts with work left tonight, so accounts already cleared but
  // still keeping a young order never fill the nightly limit: an order past
  // its period, or, 3 years after closing, a consent record or audit row
  // still there, or no order left (the empty family row goes).
  const f = sql`${family.id}`;
  const recordsLeft = sql`(EXISTS (SELECT 1 FROM consent_record c WHERE c.family_id = ${f})
    OR EXISTS (SELECT 1 FROM audit_log a WHERE a.family_id = ${f})
    OR NOT EXISTS (SELECT 1 FROM orders o WHERE o.family_id = ${f}))`;
  const isDue = sql`${closed} AND ((${recordsDue(f)} AND ${recordsLeft}) OR ${ordersDue(f)})`;
  const [heldRow] = await ctx.db.select({ n: sql<number>`count(*)` }).from(family).where(sql`${isDue} AND ${family.legalHold}`);
  const due = await ctx.db
    .select({ id: family.id })
    .from(family)
    .where(sql`${isDue} AND NOT ${family.legalHold}`)
    .limit(nightlyLimit);
  let records = 0;
  let families = 0;
  const held = Number(heldRow?.n ?? 0);
  for (const row of due) {
    const familyId = row.id;
    const scope = await loadFamilyScope(ctx.db, familyId);
    await authorize(ctx, "retention.purgeClosedAccount", { type: "family", family: scope }, { type: "family", id: familyId });
    const free = notOnLegalHold(familyId);
    const recordsGuard = sql`${recordsDue(sql`${familyId}`)} AND ${free}`;
    const [orders, consents, audits, gone] = await ctx.db.batch([
      ctx.db.delete(order).where(and(eq(order.familyId, familyId), sql`${order.createdAt} <= ${ordersBy}`, free)).returning({ id: order.id }),
      ctx.db.delete(consentRecord).where(and(eq(consentRecord.familyId, familyId), recordsGuard)).returning({ id: consentRecord.id }),
      ctx.db.delete(auditLog).where(and(eq(auditLog.familyId, familyId), recordsGuard)).returning({ id: auditLog.id }),
      // Last: only once the records are gone and no order is left to keep.
      ctx.db
        .delete(family)
        .where(and(eq(family.id, familyId), recordsGuard, sql`NOT EXISTS (SELECT 1 FROM orders o WHERE o.family_id = ${familyId})`))
        .returning({ id: family.id }),
    ]);
    records += orders.length + consents.length + audits.length;
    families += gone.length;
  }
  return { records, families, held };
}
