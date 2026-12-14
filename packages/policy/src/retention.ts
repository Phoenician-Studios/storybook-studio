// The written retention schedule for children's information (COPPA
// §312.10), shown inline in the direct notice (SS-163) and, later, the
// online notice. One row per kind of data: how long it is kept and how it is
// deleted. Indefinite retention is never allowed (CLAUDE.md).
//
// This is the single source: the notice renders it, and the retention jobs
// (workers/jobs, SS-115) must read their periods from it, so the published
// schedule and what the jobs do can't drift apart. A change to a row is a
// change to the notice in substance: bump `directNotice.version`.
//
// INTERIM, pending attorney review: the periods are the interim legal
// positions' schedule (Confluence, "Interim legal positions (pre-attorney)",
// SS-115). Most deletion jobs don't exist yet; SS-115 builds them. Parent-only
// records (orders, unfinished sign-ups) belong in the online notice, not here.

/**
 * After a parent withdraws verifiable parental consent, the family's child
 * data is deleted this many days later, unless they give consent again
 * (SS-66; interim legal positions SS-112: COPPA §312.6(a)(2) and §312.10).
 * The withdrawal deletion job reads it from here.
 */
export const withdrawalGraceDays = 30;

/** Days after a withdrawal on which the parent is reminded of the coming deletion (SS-66). */
export const withdrawalReminderDays = [1, 23] as const;

/**
 * AI rate-limit windows (SS-34) older than this are deleted by the nightly
 * retention job. Windows last one minute; a day covers the job's cadence.
 */
export const aiRateLimitRetentionHours = 24;

export interface RetentionRow {
  /** Stable key for tests, docs and the jobs. */
  readonly id: string;
  /** The data, in plain language for parents. */
  readonly data: string;
  /** How long it is kept. */
  readonly keptFor: string;
  /** How and when it is deleted. */
  readonly deletion: string;
}

export const retentionSchedule: readonly RetentionRow[] = [
  {
    id: "raw_uploads",
    data: "Photos of paper drawings you upload",
    keptFor: "Until the drawing is cleaned up",
    deletion: "Deleted within 24 hours of processing, or of processing failing",
  },
  {
    id: "untouched_drafts",
    data: "A draft book nobody has edited",
    keptFor: "12 months",
    deletion: "We email you at 11 months, then delete it",
  },
  {
    id: "books_and_account",
    data: "Finished books and the rest of your family’s account",
    keptFor: "While your account is active",
    deletion: "After 24 months with no grown-up sign-in, we email you at 60 and 30 days, then delete your children’s information and books",
  },
  {
    id: "narration",
    data: "Narration recordings",
    keptFor: "As long as their book",
    deletion: "Deleted with the book, or within 7 days of you turning narration off",
  },
  {
    id: "withdrawn_consent",
    data: "Everything about your children, after you withdraw your consent",
    keptFor: "30 days, so you can download it or change your mind",
    deletion: "Deleted 30 days after you withdraw, unless you give consent again first. We email you on day 1 and day 23",
  },
  {
    id: "child_profile",
    data: "A child’s profile (nickname, age band, avatar, PIN)",
    keptFor: "Until you delete it",
    deletion: "That child’s pages and drawings are deleted with it",
  },
  {
    id: "ai_use_log",
    data: "The record of AI help in a book (which helper, which page, which model, when; never the content)",
    keptFor: "As long as the book",
    deletion: "Deleted with the book",
  },
  {
    id: "ai_request_logs",
    data: "Our AI gateway’s request logs",
    keptFor: "Content is never logged; request details for 30 days",
    deletion: "Deleted automatically",
  },
  {
    // SS-34: the per-family and per-child AI rate-limit counters. One-minute
    // windows; a window is useless once it ends, so the nightly retention
    // job deletes every window older than `aiRateLimitRetentionHours`.
    id: "ai_rate_limits",
    data: "Counts of AI helper use per minute, to stop overuse (IDs and counts only, never content)",
    keptFor: "Up to 1 day",
    deletion: "Deleted automatically every night",
  },
  {
    id: "moderation_flags",
    data: "Safety flags on content",
    keptFor: "12 months after the flag is resolved",
    deletion: "Deleted automatically, unless the law requires us to keep it",
  },
  {
    id: "safety_holds",
    data: "Material we had to report to NCMEC or child protective services",
    keptFor: "1 year from the report, as federal law requires (18 U.S.C. §2258A(h)), or longer if legal process requires",
    deletion: "Deleted automatically when the hold ends; a hold pauses normal deletion",
  },
  {
    id: "print_files",
    data: "The print file of a book you order",
    keptFor: "Ours: 60 days after delivery, for reprint claims. Our print partner’s: at most 30 days after shipping",
    deletion: "Deleted automatically",
  },
  {
    id: "consent_records",
    data: "Your consent records and our audit log (no child content)",
    keptFor: "While your account exists, and 3 years after",
    deletion: "Deleted automatically",
  },
  {
    id: "service_logs",
    data: "Service logs (with personal information removed)",
    keptFor: "30 days or less",
    deletion: "Deleted automatically",
  },
  {
    id: "backups",
    data: "Backups",
    keptFor: "30 days",
    deletion: "They roll off; if we ever restore one, we delete again what you had deleted",
  },
];
