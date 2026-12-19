import { daysToMs, staffAuthPeriods } from "@storybook-studio/policy";
import { and, eq, inArray, isNotNull, lte, notExists, sql } from "drizzle-orm";
import { staffAuthEvent, staffAuthSession, staffAuthVerification, staffEnrollment, staffUser } from "../../schema";
import { authorize } from "../authorize";
import type { AccessContext } from "../context";
import { staffAuthEventInsert } from "../staffAuth/events";
import { sweepStaffViews } from "../staffView";
import { retentionJobActorId } from "./shared";

// The nightly sweep of staff sign-in records (SS-171), enforcing the staff
// retention schedule (packages/policy staffRetention.ts). The retention job
// only (`retention.purgeStaffAuth`). No family data is touched. Also the god
// view trail (SS-190): open views whose staff session ended are closed, and
// views that ended over a year ago are deleted with their pages.

export interface StaffAuthPurgeResult {
  /** Staff sessions past their expiry (staff_sessions). */
  readonly sessions: number;
  /** Second-factor challenges and their counters past their expiry (staff_sessions). */
  readonly challenges: number;
  /** Enrollment links that ran out (staff_sessions). */
  readonly enrollmentLinks: number;
  /** Accounts disabled, or never enrolled, for 30 days (staff_accounts). */
  readonly accounts: number;
  /** Audit events older than a year (staff_sign_in_audit). */
  readonly auditEvents: number;
  /** God views (SS-190) closed because their staff session ended without Exit (staff_view_trail). */
  readonly viewsClosed: number;
  /** God views, with their pages, that ended more than a year ago (staff_view_trail). */
  readonly views: number;
}

/** Most accounts one night removes; the rest wait for the next night. */
const accountLimit = 200;

async function deleteCount(query: Promise<{ id: string }[]>): Promise<number> {
  return (await query).length;
}

/**
 * Delete expired staff sessions, challenges and enrollment links; accounts
 * disabled or left unenrolled for 30 days (with an `expired_removed` event
 * each); and audit events older than a year. Idempotent; throws on a D1
 * error, so the sweep alerts.
 */
export async function purgeStaffAuthRecords(ctx: AccessContext, now: number = Date.now()): Promise<StaffAuthPurgeResult> {
  await authorize(ctx, "retention.purgeStaffAuth", { type: "database" }, { type: "staff_user", id: null });
  const at = new Date(now);
  const { db } = ctx;

  const sessions = await deleteCount(db.delete(staffAuthSession).where(lte(staffAuthSession.expiresAt, at)).returning({ id: staffAuthSession.id }));
  const challenges = await deleteCount(db.delete(staffAuthVerification).where(lte(staffAuthVerification.expiresAt, at)).returning({ id: staffAuthVerification.id }));
  const enrollmentLinks = await deleteCount(db.delete(staffEnrollment).where(lte(staffEnrollment.expiresAt, at)).returning({ id: staffEnrollment.id }));

  // Disabled 30 days ago, or never enrolled and no live link for 30 days
  // after the last one ran out (a link lasts 24 hours from updated_at).
  const cutoff = new Date(now - daysToMs(staffAuthPeriods.inactiveAccountDays));
  const pendingCutoff = new Date(cutoff.getTime() - staffAuthPeriods.enrollmentHours * 3_600_000);
  const due = await db
    .select({ id: staffUser.id, handle: staffUser.handle })
    .from(staffUser)
    .where(
      sql`(${and(isNotNull(staffUser.disabledAt), lte(staffUser.disabledAt, cutoff))}) OR (${and(
        eq(staffUser.twoFactorEnabled, false),
        lte(staffUser.updatedAt, pendingCutoff),
        notExists(db.select({ id: staffEnrollment.id }).from(staffEnrollment).where(eq(staffEnrollment.staffUserId, staffUser.id))),
      )})`,
    )
    .limit(accountLimit);
  if (due.length > 0) {
    await db.batch([
      db.delete(staffUser).where(inArray(staffUser.id, due.map((r) => r.id))),
      ...due.map((r) => staffAuthEventInsert(db, { kind: "expired_removed", staffUserId: r.id, staffHandle: r.handle, byHandle: retentionJobActorId }, now)),
    ]);
  }

  const auditEvents = await deleteCount(
    db
      .delete(staffAuthEvent)
      .where(lte(staffAuthEvent.occurredAt, new Date(now - daysToMs(staffAuthPeriods.auditEventDays))))
      .returning({ id: staffAuthEvent.id }),
  );
  const trail = await sweepStaffViews(db, now);
  return { sessions, challenges, enrollmentLinks, accounts: due.length, auditEvents, viewsClosed: trail.closed, views: trail.deleted };
}
