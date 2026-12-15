import { retentionPeriods } from "@storybook-studio/policy";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { auditLog, book, family, parentUser, retentionWarning } from "../../schema";
import type { EmailSender } from "../auth/email";
import { authorize } from "../authorize";
import type { AccessContext } from "../context";
import { trackedSender } from "../emailContacts";
import { loadFamilyScope } from "../loaders";
import { accountWarnBy, cutoffs, deletesAfter, hasChildDataOrBooks, lastGrownUpActivity, nightlyLimit, retentionJobActorId } from "./shared";

// Warnings before a retention deletion (SS-115). Interim legal position
// (pending attorney review): the parent is warned at 11 months before an
// untouched draft is deleted at 12, and 60 and 30 days before an inactive
// account's children's data and books are deleted at 24 months. The warning
// is recorded here first (the durable outbox, and the dashboard notice); a
// deletion needs a warning recorded at least `minimumWarningDays` earlier, so
// a late warning delays the deletion instead of skipping the notice. Emails
// go out from the outbox once an email sender exists (none is configured
// yet; the outbox keeps them until then).

export interface RetentionWarningResult {
  /** Draft warnings recorded tonight. */
  readonly drafts: number;
  /** Inactive-account warnings recorded tonight. */
  readonly accounts: number;
  /** Warnings deleted because the draft was edited or a grown-up signed in since. */
  readonly stale: number;
}

const [firstAccountWarning, finalAccountWarning] = retentionPeriods.inactiveAccountWarningDaysBefore;

async function authorizeWarn(ctx: AccessContext, familyId: string): Promise<void> {
  const scope = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "retention.warnFamily", { type: "family", family: scope }, { type: "retention_warning", id: null });
}

/** SQL: a warning activity has made stale (the draft was edited or left draft; a grown-up signed in since). */
const isStale = sql`((${retentionWarning.bookId} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM book b WHERE b.id = ${retentionWarning.bookId}
    AND b.status = 'draft' AND b.last_edited_at < ${retentionWarning.recordedAt}))
  OR (${retentionWarning.kind} = 'inactive_account' AND ${lastGrownUpActivity(sql`${retentionWarning.familyId}`)} >= ${retentionWarning.recordedAt}))`;

/** Delete the stale warnings, family by family, each after the policy allows it. Idempotent. */
async function deleteStale(ctx: AccessContext): Promise<number> {
  const families = await ctx.db.selectDistinct({ familyId: retentionWarning.familyId }).from(retentionWarning).where(isStale).limit(nightlyLimit);
  let deleted = 0;
  for (const { familyId } of families) {
    await authorizeWarn(ctx, familyId);
    const rows = await ctx.db
      .delete(retentionWarning)
      .where(and(eq(retentionWarning.familyId, familyId), isStale))
      .returning({ id: retentionWarning.id });
    deleted += rows.length;
  }
  return deleted;
}

/**
 * Record tonight's warnings: one for each draft untouched for 11 months, and
 * the 60- and 30-day warnings for each family with no grown-up sign-in for
 * 22 and 23 months that still has child data or books. First deletes the
 * warnings activity made stale, so a parent who came back starts afresh.
 * Families on legal hold get none (nothing of theirs is deleted). The
 * retention job only (`retention.warnFamily`). Idempotent: a warning already
 * recorded is kept as it is. Throws on a D1 error, so the sweep alerts.
 */
export async function recordRetentionWarnings(ctx: AccessContext, now: number = Date.now(), limit: number = nightlyLimit): Promise<RetentionWarningResult> {
  const c = cutoffs(now);
  const stale = await deleteStale(ctx);

  const drafts = await ctx.db
    .select({ bookId: book.id, familyId: book.familyId, lastEditedAt: book.lastEditedAt })
    .from(book)
    .innerJoin(family, eq(family.id, book.familyId))
    .where(
      sql`${book.status} = 'draft' AND ${book.lastEditedAt} <= ${c.draftWarnBy} AND NOT ${family.legalHold}
        AND NOT EXISTS (SELECT 1 FROM retention_warning w WHERE w.book_id = ${book.id} AND w.stage = 'draft_11_months')`,
    )
    .orderBy(asc(book.lastEditedAt))
    .limit(limit);
  let draftCount = 0;
  for (const draft of drafts) {
    await authorizeWarn(ctx, draft.familyId);
    const inserted = await ctx.db
      .insert(retentionWarning)
      .values({
        familyId: draft.familyId,
        bookId: draft.bookId,
        kind: "untouched_draft",
        stage: "draft_11_months",
        recordedAt: new Date(now),
        deletesAfter: deletesAfter(draft.lastEditedAt.getTime() + (now - c.draftDeleteBy), now),
      })
      .onConflictDoNothing()
      .returning({ id: retentionWarning.id });
    draftCount += inserted.length;
  }

  const lastActive = lastGrownUpActivity(sql`${family.id}`);
  // The stage due now; families that already have it are left out before the
  // limit, so a long queue moves forward night by night.
  const dueStage = sql`CASE WHEN ${lastActive} <= ${accountWarnBy(now, finalAccountWarning)} THEN 'account_30_days' ELSE 'account_60_days' END`;
  const families = await ctx.db
    .select({ familyId: family.id, lastActive: sql<number>`${lastActive}` })
    .from(family)
    .where(
      sql`NOT ${family.legalHold} AND ${lastActive} <= ${accountWarnBy(now, firstAccountWarning)} AND ${hasChildDataOrBooks(sql`${family.id}`)}
        AND NOT EXISTS (SELECT 1 FROM retention_warning w WHERE w.family_id = ${family.id} AND w.book_id IS NULL AND w.stage = ${dueStage})`,
    )
    .orderBy(asc(lastActive))
    .limit(limit);
  let accountCount = 0;
  for (const row of families) {
    const last = Number(row.lastActive);
    // The latest stage due; a family first seen past 23 months gets the 30-day warning only.
    const stage = last <= accountWarnBy(now, finalAccountWarning) ? "account_30_days" : "account_60_days";
    await authorizeWarn(ctx, row.familyId);
    const inserted = await ctx.db
      .insert(retentionWarning)
      .values({
        familyId: row.familyId,
        kind: "inactive_account",
        stage,
        recordedAt: new Date(now),
        deletesAfter: deletesAfter(last + (now - c.accountDeleteBy), now),
      })
      .onConflictDoNothing()
      .returning({ id: retentionWarning.id });
    accountCount += inserted.length;
  }
  return { drafts: draftCount, accounts: accountCount, stale };
}

export interface RetentionEmailResult {
  readonly sent: number;
  /** Due, but no email sender is configured here: kept in the outbox (fail safe). */
  readonly skipped: number;
  /** Failed to send: kept in the outbox and retried the next night. */
  readonly failed: number;
}

const dateLabel = (at: Date) => at.toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" });

/** The warning emails. No titles, no child names, no content: the parent signs in to see which drafts. */
export function retentionWarningEmail(kind: "untouched_draft" | "inactive_account", deleteAfter: Date): { subject: string; text: string; html: string } {
  const text =
    kind === "untouched_draft"
      ? `A draft book in your Storybook Studio account hasn’t been edited for 11 months. We delete drafts nobody has edited for 12 months, so we will delete it on or after ${dateLabel(deleteAfter)}.\n\nTo keep it, sign in and choose “Keep this draft” on your family page, or edit it.`
      : `Nobody has signed in to your Storybook Studio account for a long time. We delete your children’s information and books after 24 months with no grown-up sign-in, so we will delete them on or after ${dateLabel(deleteAfter)}.\n\nTo keep them, just sign in before then. To keep a copy, open Settings, then Your children’s data, and download it.`;
  const subject =
    kind === "untouched_draft" ? "A Storybook Studio draft will be deleted soon" : "Your children’s Storybook Studio books will be deleted soon";
  const escape = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = text
    .split("\n\n")
    .map((p) => `<p>${escape(p)}</p>`)
    .join("");
  return { subject, text, html };
}

/**
 * Send the warning emails waiting in the outbox to each verified parent of
 * the family, then mark them sent. The retention job only
 * (`retention.warnFamily`). Fail safe: without a sender nothing is sent or
 * marked and the count comes back as `skipped`; the warning still counts
 * for the deletion (it is on the dashboard). A send that throws is `failed`
 * and retried the next night.
 */
export async function sendRetentionWarningEmails(
  ctx: AccessContext,
  sender: EmailSender | undefined,
  now: number = Date.now(),
): Promise<RetentionEmailResult> {
  const due = await ctx.db
    .select({ id: retentionWarning.id, familyId: retentionWarning.familyId, kind: retentionWarning.kind, deletesAfter: retentionWarning.deletesAfter })
    .from(retentionWarning)
    .where(isNull(retentionWarning.emailedAt))
    .orderBy(asc(retentionWarning.recordedAt))
    .limit(nightlyLimit);
  let sent = 0;
  let skipped = 0;
  let failed = 0;
  for (const warning of due) {
    await authorizeWarn(ctx, warning.familyId);
    if (sender === undefined) {
      skipped++;
      continue;
    }
    const parents = await ctx.db
      .select({ email: parentUser.email })
      .from(parentUser)
      .where(and(eq(parentUser.familyId, warning.familyId), eq(parentUser.emailVerified, true)));
    const message = retentionWarningEmail(warning.kind, warning.deletesAfter);
    // SS-180: each Plunk recipient is recorded before the send, so its contact can be deleted later.
    const tracked = trackedSender(ctx.db, sender);
    try {
      for (const parent of parents) await tracked.send({ ...message, to: parent.email });
    } catch {
      failed++;
      continue;
    }
    await ctx.db.batch([
      ctx.db.update(retentionWarning).set({ emailedAt: new Date(now) }).where(inArray(retentionWarning.id, [warning.id])),
      ctx.db.insert(auditLog).values({
        familyId: warning.familyId,
        actorType: "system",
        actorId: retentionJobActorId,
        action: "retention.warning_sent",
        resourceType: "retention_warning",
        resourceId: warning.id,
        metadata: { kind: warning.kind, recipients: parents.length },
      }),
    ]);
    sent++;
  }
  return { sent, skipped, failed };
}
