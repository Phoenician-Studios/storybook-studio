import type { RetentionRow } from "./retention";

// The parent-only waitlist on the landing page (SS-45): how long a link
// works and how long an address is kept. The waitlist holds a parent's
// email address and nothing else, never anything about a child, so this is
// its own schedule: it is not in the direct notice (`retentionSchedule` is
// the children's §312.10 schedule). The public privacy notice shows it, the
// waitlist code and the nightly retention sweep (workers/jobs) read their
// periods from here, and a test there fails if the row has no rule.
//
// INTERIM, pending attorney review. Owner defaults, 2026-12-19: the link
// works for 24 hours and an unconfirmed address is deleted after 7 days.
// The 24 months for a confirmed address is a proposal (the same period as an
// inactive account); see docs/waitlist.md.

/** The periods the waitlist code and its retention rule read. */
export const waitlistPeriods = {
  /** The confirmation link in the email works for this many hours, once. */
  confirmLinkHours: 24,
  /** An address whose owner never opened the link is deleted this many days after it was entered. */
  unconfirmedDays: 7,
  /**
   * A confirmed address is deleted this many days after it was confirmed
   * (24 months), unless its owner leaves the list first. Proposed, interim.
   */
  confirmedDays: 730,
  /** Confirmation emails one address can be sent within the resend window, the first included. */
  maxConfirmationEmails: 3,
  /** The resend window, in hours. */
  confirmationEmailWindowHours: 24,
  /**
   * New addresses accepted per hour, across everyone. Past it the form says
   * to try again later: a backstop, behind Turnstile, against the form being
   * used to send confirmation emails to strangers in bulk.
   */
  maxNewAddressesPerHour: 200,
} as const;

export const waitlistRetentionSchedule: readonly RetentionRow[] = [
  {
    id: "waitlist",
    data: "The email address you put on our waitlist, with the time you confirmed you’re an adult. Never anything about your children",
    keptFor:
      "Until you leave the list, and at most 24 months after you confirmed your address. An address that is never confirmed: 7 days",
    deletion:
      "Deleted from the list as soon as you use the “leave the waitlist” link in any waitlist email, and with your parent account if you delete that; otherwise automatically. Backups roll off within 30 days",
  },
];
