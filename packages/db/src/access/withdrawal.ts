import { withdrawalGraceDays, withdrawalReminderDays } from "@storybook-studio/policy";
import { and, asc, eq, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { auditLog, childProfile, parentUser, withdrawalDeletion } from "../schema";
import type { EmailSender } from "./auth/email";
import { authorize } from "./authorize";
import { childDeletionStatements, isOnLegalHold, notOnLegalHold } from "./childDeletion";
import { isGranted } from "./consent/writes";
import type { AccessContext } from "./context";
import type { Database } from "./db";
import { trackedSender } from "./emailContacts";
import { AccessDeniedError } from "./errors";
import { loadFamilyScope } from "./loaders";
import type { MediaBucket } from "./media/context";
import { purgeQueuedMedia } from "./media/purge";

// Deleting a family's child data after consent is withdrawn (SS-66). Interim
// legal position (SS-112, pending attorney review): withdrawing VPC stops all
// collection and use at once, and schedules deletion of all the family's
// child data `withdrawalGraceDays` later, with reminders on the days in
// `withdrawalReminderDays`. Export works throughout; giving consent again
// within the window cancels the deletion. A legal hold pauses it.
//
// The schedule row is written in the same batch as the withdrawal and
// cancelled in the same batch as a new consent (consent/consent.ts). The
// nightly retention job runs the reminders and the deletion as the
// retention system actor; each statement re-checks, when it runs, that the
// row is still scheduled, consent wasn't given again and no hold is set.

const dayMs = 86_400_000;

/** When a withdrawal at `withdrawnAt` deletes the family's child data. */
export function deletionDueAt(withdrawnAt: number): number {
  return withdrawnAt + withdrawalGraceDays * dayMs;
}

const [firstReminderDay, finalReminderDay] = withdrawalReminderDays;

/** The scheduled row for the family right now. */
function activeRow(familyId: string): SQL {
  return sql`(SELECT id FROM withdrawal_deletion WHERE family_id = ${familyId} AND status = 'scheduled')`;
}

/**
 * The statements a VPC withdrawal adds to its batch (put them before the
 * revocation rows): schedule the deletion and audit it, only if VPC is still
 * granted when the batch runs and nothing is scheduled yet. Internal.
 */
export function scheduleWithdrawalDeletion(db: Database, familyId: string, parentUserId: string | null, now: number) {
  const id = crypto.randomUUID();
  const deleteAfter = deletionDueAt(now);
  const when = sql`${isGranted(familyId, "vpc")} AND NOT EXISTS ${activeRow(familyId)}`;
  // insert().select() lists every column in schema order (schema/safety.ts, schema/retention.ts).
  return [
    db.insert(auditLog).select(sql`
      SELECT ${crypto.randomUUID()}, ${now}, ${familyId}, 'parent', ${parentUserId}, 'child_data.deletion_scheduled', 'withdrawal_deletion', ${id},
        json_object('deleteAfter', ${deleteAfter})
      WHERE ${when}`),
    db.insert(withdrawalDeletion).select(sql`
      SELECT ${id}, ${familyId}, 'scheduled', ${now}, ${deleteAfter}, NULL, NULL, NULL, NULL, NULL
      WHERE ${when}`),
  ] as const;
}

/** The statements a new VPC grant adds to its batch: cancel a scheduled deletion and audit it. Internal. */
export function cancelWithdrawalDeletion(db: Database, familyId: string, parentUserId: string | null, now: number) {
  return [
    db.insert(auditLog).select(sql`
      SELECT ${crypto.randomUUID()}, ${now}, ${familyId}, 'parent', ${parentUserId}, 'child_data.deletion_cancelled', 'withdrawal_deletion', id, NULL
      FROM withdrawal_deletion WHERE family_id = ${familyId} AND status = 'scheduled'`),
    db
      .update(withdrawalDeletion)
      .set({ status: "cancelled", cancelledAt: new Date(now) })
      .where(and(eq(withdrawalDeletion.familyId, familyId), eq(withdrawalDeletion.status, "scheduled"))),
  ] as const;
}

/** When the family's child data will be deleted, or null if no deletion is scheduled. Internal: callers authorize. */
export async function scheduledDeletionFor(db: Database, familyId: string): Promise<Date | null> {
  const [row] = await db
    .select({ deleteAfter: withdrawalDeletion.deleteAfter })
    .from(withdrawalDeletion)
    .where(and(eq(withdrawalDeletion.familyId, familyId), eq(withdrawalDeletion.status, "scheduled")));
  return row?.deleteAfter ?? null;
}

const dateLabel = (at: Date) => at.toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });

/** The reminder and done emails. No child names or content: parents only, and the date. */
function emailFor(kind: "first" | "final" | "done", deleteAfter: Date): { subject: string; text: string; html: string } {
  const { subject, text } = emailText(kind, deleteAfter);
  // Plain text only, so the HTML part is the same paragraphs, escaped.
  const escape = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = text
    .split("\n\n")
    .map((p) => `<p>${escape(p)}</p>`)
    .join("");
  return { subject, text, html };
}

function emailText(kind: "first" | "final" | "done", deleteAfter: Date): { subject: string; text: string } {
  const how =
    "To keep it, sign in to Storybook Studio and give your consent again before then. To keep a copy, open Settings, then Your children’s data, and download it.";
  switch (kind) {
    case "first":
      return {
        subject: "We’ll delete your children’s Storybook Studio data in 30 days",
        text: `You withdrew your consent, so we have stopped collecting and using your children’s information. We will delete all of it, including their books and drawings, on ${dateLabel(deleteAfter)}.\n\n${how}`,
      };
    case "final":
      return {
        subject: "One week left: your children’s Storybook Studio data",
        text: `As you asked, we will delete all of your children’s information, including their books and drawings, on ${dateLabel(deleteAfter)}.\n\n${how}`,
      };
    case "done":
      return {
        subject: "We’ve deleted your children’s Storybook Studio data",
        text: "As you asked when you withdrew your consent, we have deleted your children’s information, including their books and drawings. Copies in our backups are removed within 30 days. Your parent account stays open; you can close it in Settings.",
      };
  }
}

export interface WithdrawalReminderResult {
  readonly sent: number;
  /** Emails due but not sent because no email sender is configured here (fail safe: retried the next night). */
  readonly skipped: number;
  /** Families whose email failed to send: retried the next night. */
  readonly failed: number;
}

interface DueEmail {
  readonly id: string;
  readonly familyId: string;
  readonly kind: "first" | "final" | "done";
  readonly deleteAfter: Date;
}

async function dueEmails(db: Database, now: number): Promise<DueEmail[]> {
  const rows = await db
    .select({
      id: withdrawalDeletion.id,
      familyId: withdrawalDeletion.familyId,
      status: withdrawalDeletion.status,
      withdrawnAt: withdrawalDeletion.withdrawnAt,
      deleteAfter: withdrawalDeletion.deleteAfter,
      firstReminderAt: withdrawalDeletion.firstReminderAt,
      finalReminderAt: withdrawalDeletion.finalReminderAt,
    })
    .from(withdrawalDeletion)
    .where(
      or(
        and(eq(withdrawalDeletion.status, "scheduled"), or(isNull(withdrawalDeletion.firstReminderAt), isNull(withdrawalDeletion.finalReminderAt))),
        // Done, and every R2 object queued for the family is gone, this
        // deletion's and any earlier one's (the media purge may still be retrying).
        and(
          eq(withdrawalDeletion.status, "completed"),
          isNull(withdrawalDeletion.doneNoticeAt),
          sql`NOT EXISTS (SELECT 1 FROM media_deletion m WHERE m.family_id = ${withdrawalDeletion.familyId})`,
        ),
      ),
    )
    .orderBy(asc(withdrawalDeletion.withdrawnAt));
  const due: DueEmail[] = [];
  for (const row of rows) {
    if (row.status === "completed") {
      due.push({ id: row.id, familyId: row.familyId, kind: "done", deleteAfter: row.deleteAfter });
      continue;
    }
    const since = now - row.withdrawnAt.getTime();
    // One email a night per family: the final reminder replaces a first one that never went out.
    if (row.finalReminderAt === null && since >= finalReminderDay * dayMs) {
      due.push({ id: row.id, familyId: row.familyId, kind: "final", deleteAfter: row.deleteAfter });
    } else if (row.firstReminderAt === null && since >= firstReminderDay * dayMs && since < finalReminderDay * dayMs) {
      due.push({ id: row.id, familyId: row.familyId, kind: "first", deleteAfter: row.deleteAfter });
    }
  }
  return due;
}

/**
 * Send the reminders due tonight (day 1 and day 23 after a withdrawal) and
 * the "deletion done" emails, to each verified parent of the family. The
 * retention job only (`childData.remindWithdrawn`, refused once the family
 * has VPC again; the done email is sent while it still has none).
 *
 * Fail safe: without an email sender (none is configured in deployed
 * environments yet), nothing is sent or marked, and the count comes back as
 * `skipped` so the job can log it; the deletion itself goes ahead on time
 * regardless. A send that throws is counted as `failed` and retried the next
 * night. Marks each email sent only after it went out.
 */
export async function sendWithdrawalReminders(
  ctx: AccessContext,
  sender: EmailSender | undefined,
  now: number = Date.now(),
): Promise<WithdrawalReminderResult> {
  const due = await dueEmails(ctx.db, now);
  let sent = 0;
  let skipped = 0;
  let failed = 0;
  for (const email of due) {
    const family = await loadFamilyScope(ctx.db, email.familyId);
    try {
      await authorize(ctx, "childData.remindWithdrawn", { type: "family", family }, { type: "withdrawal_deletion", id: email.id });
    } catch (error) {
      // Consent given again in the meantime: no reminder (the deletion is being
      // cancelled). A done notice for a family that came back isn't needed:
      // mark it, so the refusal isn't repeated every night.
      if (error instanceof AccessDeniedError && error.reason === "consent_granted") {
        if (email.kind === "done") await ctx.db.update(withdrawalDeletion).set({ doneNoticeAt: new Date(now) }).where(eq(withdrawalDeletion.id, email.id));
        continue;
      }
      throw error;
    }
    if (sender === undefined) {
      skipped++;
      continue;
    }
    const parents = await ctx.db
      .select({ email: parentUser.email })
      .from(parentUser)
      .where(and(eq(parentUser.familyId, email.familyId), eq(parentUser.emailVerified, true)));
    const message = emailFor(email.kind, email.deleteAfter);
    // SS-180: each Plunk recipient is recorded before the send, so its contact can be deleted later.
    const tracked = trackedSender(ctx.db, sender);
    try {
      for (const parent of parents) await tracked.send({ ...message, to: parent.email });
    } catch {
      failed++;
      continue;
    }
    const at = new Date(now);
    const set =
      email.kind === "done"
        ? { doneNoticeAt: at }
        : email.kind === "final"
          ? { finalReminderAt: at, firstReminderAt: sql`COALESCE(${withdrawalDeletion.firstReminderAt}, ${now})` }
          : { firstReminderAt: at };
    await ctx.db.batch([
      ctx.db.update(withdrawalDeletion).set(set).where(eq(withdrawalDeletion.id, email.id)),
      ctx.db.insert(auditLog).values({
        familyId: email.familyId,
        actorType: "system",
        actorId: "job:retention",
        action: "child_data.deletion_notice_sent",
        resourceType: "withdrawal_deletion",
        resourceId: email.id,
        metadata: { notice: email.kind, recipients: parents.length },
      }),
    ]);
    sent++;
  }
  return { sent, skipped, failed };
}

export interface WithdrawalPurgeResult {
  /** Families whose child data was deleted tonight. */
  readonly families: number;
  /** Child profiles deleted, with everything linked to them. */
  readonly children: number;
  /** Families due but on legal hold: kept, and checked again the next night. */
  readonly held: number;
  /** Files whose R2 objects are left for the media purge. */
  readonly filesPending: number;
}

/**
 * Delete all the child data of every family whose withdrawal deletion is
 * due: each child profile with its pages, own books and files (R2 objects
 * included), as a parent's own deletion does, then mark the deletion
 * completed. The retention job only (`childData.purgeWithdrawn`: refused if
 * the family has VPC again). A family on legal hold is skipped and stays
 * scheduled. Each family is one D1 batch whose every statement re-checks,
 * when it runs, that the deletion is still scheduled, VPC wasn't given again
 * and no hold was set; a consent given at the last moment wins.
 *
 * Parent accounts, consent records and the audit log stay (retention
 * schedule: consent records). Throws on a D1 error, so the sweep retries and
 * alerts; families already done stay done.
 */
export async function purgeWithdrawnChildData(
  ctx: AccessContext,
  media: { readonly bucket: MediaBucket },
  now: number = Date.now(),
): Promise<WithdrawalPurgeResult> {
  const due = await ctx.db
    .select({ id: withdrawalDeletion.id, familyId: withdrawalDeletion.familyId })
    .from(withdrawalDeletion)
    .where(and(eq(withdrawalDeletion.status, "scheduled"), lte(withdrawalDeletion.deleteAfter, new Date(now))))
    .orderBy(asc(withdrawalDeletion.deleteAfter));
  let families = 0;
  let children = 0;
  let held = 0;
  let filesPending = 0;
  for (const row of due) {
    const family = await loadFamilyScope(ctx.db, row.familyId);
    try {
      await authorize(ctx, "childData.purgeWithdrawn", { type: "family", family }, { type: "withdrawal_deletion", id: row.id });
    } catch (error) {
      // Consent given again: never delete (a new consent cancels the schedule in its own batch).
      if (error instanceof AccessDeniedError && error.reason === "consent_granted") continue;
      throw error;
    }
    if (await isOnLegalHold(ctx.db, row.familyId)) {
      held++;
      continue;
    }
    const guard = sql`EXISTS (SELECT 1 FROM withdrawal_deletion WHERE id = ${row.id} AND status = 'scheduled')
      AND NOT COALESCE(${isGranted(row.familyId, "vpc")}, 0) AND ${notOnLegalHold(row.familyId)}`;
    const kids = await ctx.db.select({ id: childProfile.id }).from(childProfile).where(eq(childProfile.familyId, row.familyId));
    const requestId = crypto.randomUUID();
    const statements = kids.flatMap((kid) =>
      childDeletionStatements(ctx.db, {
        familyId: row.familyId,
        childProfileId: kid.id,
        requestId,
        auditId: crypto.randomUUID(),
        actor: { type: "system", id: "job:retention" },
        reason: "consent_withdrawn",
        guard,
      }),
    );
    const done = [
      ctx.db.insert(auditLog).select(sql`
        SELECT ${crypto.randomUUID()}, ${now}, ${row.familyId}, 'system', 'job:retention', 'child_data.deleted_after_withdrawal', 'withdrawal_deletion', ${row.id},
          json_object('children', ${kids.length})
        WHERE ${guard}`),
      // Last: the other statements' guard needs the row still scheduled.
      ctx.db
        .update(withdrawalDeletion)
        .set({ status: "completed", completedAt: new Date(now) })
        .where(and(eq(withdrawalDeletion.id, row.id), guard)),
    ] as const;
    const [first, ...rest] = [...done.slice(0, 1), ...statements, ...done.slice(1)];
    if (first === undefined) throw new Error("unreachable: the batch always has the completion rows");
    await ctx.db.batch([first, ...rest]);
    const [after] = await ctx.db.select({ status: withdrawalDeletion.status }).from(withdrawalDeletion).where(eq(withdrawalDeletion.id, row.id));
    filesPending += await purgeQueuedMedia(ctx.db, media.bucket, requestId);
    if (after?.status !== "completed") continue;
    families++;
    children += kids.length;
  }
  return { families, children, held, filesPending };
}
