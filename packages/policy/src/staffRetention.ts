import type { RetentionRow } from "./retention";

// Staff sign-in (SS-171): how long staff accounts, sessions and their audit
// trail are kept. Staff are our own team, not families, so this is an
// internal schedule. It is not in the direct notice or on /privacy, which
// describe children's information (COPPA §312.10). Same shape as
// `retentionSchedule`: the nightly retention sweep (workers/jobs) enforces
// every row, and a test there fails if a row has no rule.
//
// INTERIM, pending attorney review. Staff data is employee data, not child
// data: COPPA doesn't set a period. The periods follow data minimization and
// common security practice; see docs/staff-auth.md ("Retention").

/** The periods the staff-auth code and the retention rule read. */
export const staffAuthPeriods = {
  /** A staff session lasts this long and is never extended. */
  sessionHours: 12,
  /** The second-factor step of a sign-in must be finished within this many minutes. */
  challengeMinutes: 10,
  /** An enrollment link from the operator CLI works for this many hours, once. */
  enrollmentHours: 24,
  /**
   * A disabled account, or one whose enrollment link ran out without being
   * used, is deleted this many days later. Long enough to undo a mistaken
   * disable; short enough that a leaver's account doesn't linger.
   */
  inactiveAccountDays: 30,
  /**
   * Staff sign-in audit events (sign-in, sign-out, failed attempts, account
   * changes) are kept this long, then deleted. One year is the common floor
   * for security audit trails (for example PCI DSS v4 requirement 10.5.1), and
   * enough to investigate misuse of the staff tools found months later.
   */
  auditEventDays: 365,
  /**
   * The god view trail (SS-190): who viewed which family as whom, why, when
   * and which pages. Kept this long after the view ended, like the sign-in
   * trail, then deleted.
   */
  staffViewTrailDays: 365,
  /** Most pages one view records; the rest of a runaway view isn't stored. */
  staffViewMaxPages: 2000,
  /** Failed password or second-factor attempts per staff account within the window before sign-in locks. */
  maxFailedAttempts: 5,
  /** The lockout window, in minutes. */
  failedAttemptWindowMinutes: 15,
} as const;

export const staffRetentionSchedule: readonly RetentionRow[] = [
  {
    id: "staff_accounts",
    data: "Staff accounts: handle, work email, role, password hash, the TOTP secret (encrypted) and recovery codes (hashed)",
    keptFor: "While the person is on staff",
    deletion:
      "Deleted by the operator CLI when someone leaves (remove), or automatically 30 days after an account is disabled or its enrollment link ran out unused",
  },
  {
    id: "staff_sessions",
    data: "Staff sessions and one-time sign-in challenges and enrollment links",
    keptFor: "A session 12 hours (never extended), a second-factor challenge 10 minutes, an enrollment link 24 hours",
    deletion: "Deleted on sign-out, when the account is disabled or removed, and every expired one is deleted each night",
  },
  {
    id: "staff_sign_in_audit",
    data: "Staff sign-in audit events: sign-in, sign-out, failed attempts, lockouts and account changes (handle, kind, time; no IP address, password or code)",
    keptFor: "1 year",
    deletion: "Deleted automatically each night once older than 1 year, also after the account is removed",
  },
  {
    id: "staff_view_trail",
    data: "The god view trail (SS-190): which staff handle viewed which family as its parent or a child, the reason they gave, when the view started and ended, and the paths of the pages viewed (no page content)",
    keptFor: "1 year after the view ended",
    deletion:
      "Deleted automatically each night once the view ended more than 1 year ago; a view whose staff session ended without Exit is closed by the same sweep",
  },
];
