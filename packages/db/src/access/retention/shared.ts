import { daysToMs, minimumWarningDays, retentionPeriods } from "@storybook-studio/policy";
import { sql, type SQL } from "drizzle-orm";

// Shared SQL for the retention rules (SS-115). Internal to the data-access
// modules: every caller authorizes first. Periods come from the published
// schedule (packages/policy retention.ts), never from here.

/** Most families or books one rule works through in a night. The rest wait for the next night. */
export const nightlyLimit = 200;

/** The retention job, as audit rows name it. */
export const retentionJobActorId = "job:retention";

/**
 * SQL: when the family last had a grown-up sign-in, in milliseconds. The
 * latest of each parent's recorded sign-in (or, for accounts from before
 * that column, their account creation) and any session still on record;
 * the family's own creation if it has no parent.
 */
export function lastGrownUpActivity(familyIdColumn: SQL): SQL {
  return sql`COALESCE((SELECT max(v) FROM (
      SELECT COALESCE(p.last_signed_in_at, p.created_at) AS v FROM parent_user p WHERE p.family_id = ${familyIdColumn}
      UNION ALL
      SELECT s.created_at AS v FROM auth_session s JOIN parent_user p ON p.id = s.parent_user_id WHERE p.family_id = ${familyIdColumn})),
    (SELECT f2.created_at FROM family f2 WHERE f2.id = ${familyIdColumn}))`;
}

/** SQL: the family holds child data or books, so an inactivity deletion would delete something. */
export function hasChildDataOrBooks(familyIdColumn: SQL): SQL {
  return sql`(EXISTS (SELECT 1 FROM child_profile c WHERE c.family_id = ${familyIdColumn}) OR EXISTS (SELECT 1 FROM book b WHERE b.family_id = ${familyIdColumn}))`;
}

/** The cut-offs for one run, from the schedule. */
export function cutoffs(now: number) {
  return {
    /** A warning recorded at or before this is old enough to delete on. */
    warnedBy: now - daysToMs(minimumWarningDays),
    draftDeleteBy: now - daysToMs(retentionPeriods.untouchedDraftDays),
    draftWarnBy: now - daysToMs(retentionPeriods.untouchedDraftWarningDays),
    accountDeleteBy: now - daysToMs(retentionPeriods.inactiveAccountDays),
    rawUploadUnprocessedBy: now - daysToMs(retentionPeriods.rawUploadUnprocessedDays),
    moderationFlagBy: now - daysToMs(retentionPeriods.moderationFlagDays),
    unresolvedFlagBy: now - daysToMs(retentionPeriods.moderationFlagUnresolvedDays),
    deletionTargetBy: now - daysToMs(retentionPeriods.deletionRequestTargetDays),
    aiVersionIdleBy: now - daysToMs(retentionPeriods.aiVersionUnchosenDays),
  };
}

/** When the account warning for `stage` is due, as a cut-off on the last activity. */
export function accountWarnBy(now: number, daysBefore: number): number {
  return now - daysToMs(retentionPeriods.inactiveAccountDays - daysBefore);
}

/** The earliest a warned deletion may run: its scheduled date, and never before the minimum warning period. */
export function deletesAfter(scheduledAt: number, now: number): Date {
  return new Date(Math.max(scheduledAt, now + daysToMs(minimumWarningDays)));
}
