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
// SS-115). The nightly retention sweep (workers/jobs, SS-115) enforces every
// row with a time limit; a row no job enforces says why in `notEnforcedByJob`,
// and a test fails if a row has neither. Parent-only records (orders,
// unfinished sign-ups) belong in the online notice, not here.

/**
 * After a parent withdraws verifiable parental consent, the family's child
 * data is deleted this many days later, unless they give consent again
 * (SS-66; interim legal positions SS-112: COPPA §312.6(a)(2) and §312.10).
 * The withdrawal deletion job reads it from here.
 */
export const withdrawalGraceDays = 30;

/** Days after a withdrawal on which the parent is reminded of the coming deletion (SS-66). */
export const withdrawalReminderDays = [1, 23] as const;

const dayMs = 86_400_000;

/**
 * The periods the retention jobs read (SS-115), in days unless noted. Each
 * matches the plain-language row below; a test checks they agree.
 * INTERIM, pending attorney review.
 */
export const retentionPeriods = {
  /**
   * A raw upload with no `delete_after` yet (never processed) is treated as
   * failed processing after this many days and deleted. Normally processing
   * sets `delete_after` to 24 hours after it finishes or fails.
   */
  rawUploadUnprocessedDays: 7,
  /** A draft nobody has edited for this long is deleted. */
  untouchedDraftDays: 365,
  /** The warning before that, this many days after the last edit (11 months). */
  untouchedDraftWarningDays: 335,
  /** A family with no grown-up sign-in for this long loses its children's data and books (24 months). */
  inactiveAccountDays: 730,
  /** Warnings this many days before the inactive-account deletion. */
  inactiveAccountWarningDaysBefore: [60, 30],
  /** Narration recordings go within this many days of narration being turned off. */
  narrationOffDays: 7,
  /** A resolved moderation flag is deleted this many days after it was resolved (12 months). */
  moderationFlagDays: 365,
  /**
   * Backstop: a flag never resolved is deleted this many days after it was
   * raised (24 months), so none is kept forever while nothing resolves flags
   * (staff review is SS-110). INTERIM, pending attorney review: twice the
   * resolved period, so an open flag outlives any review that could act on
   * it; a family on legal hold (NCMEC and abuse reports) keeps it regardless.
   */
  moderationFlagUnresolvedDays: 730,
  /**
   * An AI version of a page's picture (SS-86) that isn't in the book is
   * deleted this many days after it was made or last taken out of the book,
   * so the child can still switch back for a while. One whose page or
   * original is gone is deleted at the next sweep. INTERIM, pending attorney
   * review: data minimization (COPPA §312.10) for derived copies of a child's
   * drawing no one chose; the chosen one is part of the book.
   */
  aiVersionUnchosenDays: 30,
  /** A parent's deletion request is done within this many days (posted), with this target. */
  deletionRequestMaxDays: 30,
  deletionRequestTargetDays: 7,
  /** Backups (the nightly export and D1 Time Travel) roll off after this many days. */
  backupDays: 30,
  /**
   * AI Gateway request logs (metadata only: payload logging is off) are
   * deleted this many days after the request, each night, by the jobs
   * Worker (SS-168) through the AI Gateway logs API. INTERIM, pending
   * attorney review (the SS-115 schedule).
   */
  aiGatewayLogDays: 30,
  /**
   * A closed account's consent records and audit log are deleted this many
   * days after the account was deleted (3 years; "while your account
   * exists, and 3 years after"). SS-165.
   */
  closedAccountRecordDays: 1095,
  /**
   * Order records (parent data only: amounts, tax, status, dates) are kept
   * this many days after the order (7 years, for tax), also after the account
   * is deleted. SS-165. [unverified] in the interim schedule: the attorney
   * confirms the period.
   */
  orderRecordDays: 2555,
  /**
   * Print PDFs (SS-97) are deleted this many days after the print job was
   * delivered: 60 days, so a reprint claim (21 days after delivery, interim
   * legal positions SS-101) can still use the same file. INTERIM, pending
   * attorney review (Confluence 6750209, SS-115 schedule).
   */
  printFileAfterDeliveryDays: 60,
  /**
   * Backstop when no delivery is recorded: this many days after shipping
   * (60 days after delivery, plus up to 30 days in transit). INTERIM.
   */
  printFileAfterShipDays: 90,
  /**
   * After a print job is cancelled or fails: nothing will be printed or
   * reprinted, so the file goes soon; 30 days lets support re-check a failed
   * job. INTERIM, pending attorney review (§312.10 data minimization).
   */
  printFileAfterCancelDays: 30,
  /**
   * A parent's download ZIP (SS-166: the JSON plus the children's drawings
   * and recordings) is deleted as soon as its download finishes, and at the
   * latest this many hours after it was made. INTERIM, pending attorney
   * review: a copy made only for the parent to take away has no purpose once
   * taken (COPPA §312.10), and a day covers a slow or interrupted download.
   */
  dataExportHours: 24,
  /**
   * How often the download-ZIP clean-up runs (workers/jobs, hourly). A ZIP
   * expires `dataExportHours - dataExportSweepHours` after it was made, so the
   * next run deletes it within `dataExportHours` even if it was never
   * downloaded (SS-166).
   */
  dataExportSweepHours: 1,
  /**
   * A parent's screen PDF of an approved book (SS-104), made only when the
   * parent asks for it, lasts at most this many hours, and goes sooner once
   * the book changes. The same hourly clean-up as the ZIPs deletes it, so
   * it expires `bookPdfHours - dataExportSweepHours` after it was made.
   * INTERIM, pending attorney review: a copy made only for the parent to
   * take away, like the ZIP (COPPA §312.10).
   */
  bookPdfHours: 24,
  /**
   * A family share link (SS-103) works for this many days, then stops by
   * itself; the hourly clean-up deletes its record. INTERIM, pending attorney
   * review (Q3): short on purpose. The Settings mockup says 30 days.
   */
  shareLinkDays: 7,
  /**
   * The live editing room of a book (SS-121) keeps at most this many version
   * snapshots of the book's document; a new one replaces the oldest. One is
   * taken at most every `bookRoomSnapshotMinutes` while someone edits, and
   * when the last person leaves. INTERIM, pending attorney review: enough to
   * undo a few weeks of a family's sessions (version history, product plan
   * §4) without keeping every keystroke (COPPA §312.10).
   */
  bookRoomSnapshots: 50,
  bookRoomSnapshotMinutes: 10,
  /**
   * Page version history (SS-76): each page keeps at most this many saved
   * versions (its words, layout and drawing as they were), and each is
   * deleted this many days after it was saved. A save starts a new version
   * only when the page's last one is older than `pageVersionEditMinutes`
   * (or it removes most of the page's words); a restore and an AI change
   * always save one first. INTERIM, pending attorney review: enough to undo
   * a mistake found weeks later (product plan §4, "mistakes are never
   * lost") without keeping every keystroke or old drawing (COPPA §312.10).
   */
  pageVersionsPerPage: 20,
  pageVersionDays: 90,
  pageVersionEditMinutes: 10,
  /**
   * A character (SS-75) whose picture never finished uploading (the tab
   * closed, the upload failed) is deleted by the nightly `characters` rule
   * once it is this many hours old. Finished characters have no period of
   * their own: they last until removed, or until the child or the account
   * is deleted (also after `inactiveAccountDays` with no grown-up sign-in).
   * INTERIM, pending attorney review.
   */
  characterUploadUnfinishedHours: 24,
  /**
   * A parent's contact at the email provider (SS-180, Plunk), with the
   * email and event records the provider keeps on it, is deleted once no
   * email has been sent to that address for this many days (24 months).
   * INTERIM, pending attorney review: owner decision 2026-12-15, matching
   * the 24-month inactive-account period (`inactiveAccountDays`), so a
   * family that is still active keeps getting its account email, and none
   * of a parent's email history stays with the vendor indefinitely. A
   * deleted account's addresses go at the next nightly sweep instead
   * (`parentRecordSchedule`).
   */
  emailContactIdleDays: 730,
} as const;

/**
 * Days between a parent asking to delete the whole account and the deletion
 * (SS-165): none. INTERIM, pending attorney review.
 *
 * COPPA §312.6(a)(2) lets a parent "direct the operator to delete" their
 * child's information, and §312.10 allows keeping it only while it serves the
 * purpose it was collected for; once the parent closes the account, none is
 * left. A cancel window would keep children's data after the parent asked us
 * to delete it, and the request is already hard to make by mistake: it needs
 * the grown-up PIN, the account password and a ticked confirmation, and the
 * dashboard offers the download first. So the deletion runs at once (files in
 * storage within the posted 7 days, always within 30). A legal hold is the
 * only thing that delays it (`safety_holds`): the request is recorded and
 * runs when the hold ends.
 */
export const accountDeletionGraceDays = 0;

/** One kind of record a deleted account keeps, why, and for how long (SS-165). */
export interface AccountDeletionKeep {
  /** Stable key for tests and docs. */
  readonly id: string;
  /** The data, in plain language for parents. */
  readonly data: string;
  /** How long it is kept after the account is deleted. */
  readonly keptFor: string;
  /** Why it is kept (the legal or business need, §312.10). */
  readonly why: string;
  /** The retention schedule row (or `retentionPeriods` entry) that sets the period. */
  readonly period: keyof typeof retentionPeriods | "legal_hold";
}

/**
 * What deleting the whole account keeps (SS-165), and nothing else: every
 * child's data, books, drawings and files (R2 included), the parent
 * accounts, sign-ins, addresses and all other family data are deleted at
 * once. None of these holds child content or a child's profile. The nightly
 * `closed-accounts` rule deletes each when its period runs out, then the
 * empty family row. INTERIM, pending attorney review.
 */
export const accountDeletionKeeps: readonly AccountDeletionKeep[] = [
  {
    id: "consent_records",
    data: "Your consent records: which consents were given or withdrawn, when, how you were verified and which notice you saw (no child content, no name or email)",
    keptFor: "3 years",
    why: "To show we had your verifiable consent while we held your children’s information (COPPA §312.5), if we are ever asked",
    period: "closedAccountRecordDays",
  },
  {
    id: "audit_log",
    data: "Our audit log of your account: what was done and when, by IDs and counts only (no child content, no name or email), including the record that you deleted the account",
    keptFor: "3 years",
    why: "To show what we did with your data, the deletion included, and to delete it again if we ever restore a backup",
    period: "closedAccountRecordDays",
  },
  {
    id: "orders",
    data: "Order records: amounts, tax, status and dates. Never a child’s information; your name, email and address are deleted",
    keptFor: "7 years after the order",
    why: "Tax and accounting law. Our payment provider keeps its own payment records under its terms",
    period: "orderRecordDays",
  },
  {
    // Worded without "hold" or "report": the dashboard shows this list to
    // every parent, and must never hint that a hold applies to them.
    id: "safety_holds",
    data: "Anything a law requires us to keep for longer",
    keptFor: "Only as long as that law requires, then deleted as above",
    why: "See “Information we must keep for a legal reason” in our retention schedule",
    period: "legal_hold",
  },
];

/**
 * No retention deletion happens unless its warning was recorded at least
 * this many days before (SS-115). The jobs check it in SQL, so a late or
 * missed warning (the job was down, the email provider failed) pushes the
 * deletion back instead of deleting without notice.
 *
 * INTERIM, pending attorney review. COPPA (16 CFR 312.10) requires deletion
 * once data is no longer reasonably necessary and doesn't require notice
 * before it; the notice is ours. 30 days matches the schedule we post (a
 * warning at 11 months before the 12-month draft deletion; the last account
 * warning 30 days before), the 30 days we give after a consent withdrawal
 * (SS-112), and is within the range of published practice (Khan Academy
 * gives about 90 days before an inactivity deletion; Clever handles deletion
 * requests within 30). A longer floor would keep children's data longer than
 * posted; a shorter one would give a parent less time than we promise.
 */
export const minimumWarningDays = 30;

/** Days to milliseconds, for the jobs. */
export function daysToMs(days: number): number {
  return days * dayMs;
}

export interface RetentionRow {
  /** Stable key for tests, docs and the jobs. */
  readonly id: string;
  /** The data, in plain language for parents. */
  readonly data: string;
  /** How long it is kept. */
  readonly keptFor: string;
  /** How and when it is deleted. */
  readonly deletion: string;
  /**
   * Why no retention job enforces this row, if none does (SS-115): no time
   * limit of its own, a platform setting, or data that doesn't exist yet. A
   * test in workers/jobs fails if a row has no enforcing job and no reason.
   * Not shown to parents.
   */
  readonly notEnforcedByJob?: string;
}

export const retentionSchedule: readonly RetentionRow[] = [
  {
    // SS-74: the photo exactly as it arrived (with any location or camera
    // details it carried). Processing keeps a copy without those details
    // (the `paper_drawings` row) and deletes this one at once; the nightly
    // `raw_uploads` rule deletes any left after 24 hours.
    id: "raw_uploads",
    data: "Photos of paper drawings you upload, as they arrived (with any location or camera details the photo carried)",
    keptFor: "Until the drawing is cleaned up",
    deletion: "Deleted within 24 hours of processing, or of processing failing",
  },
  {
    // SS-74: what processing keeps of a photo of a paper drawing: the photo
    // itself, upright and with every metadata block removed (EXIF, GPS
    // location, XMP, comments), and the cleaned-up picture. Book `drawing`
    // assets in R2, held until image moderation passes them. They go with
    // the book, the child (`childAssets`) or the account, or when the parent
    // or the uploader deletes them. INTERIM, pending attorney review.
    id: "paper_drawings",
    data: "Your child’s paper drawings from those photos: the photo without its location or camera details, and the tidied-up picture",
    keptFor: "As long as the book, until your child or you remove it",
    deletion: "Deleted with the book, with the child whose drawing it is, or with your account (also after 24 months with no grown-up sign-in). Pages it was put on keep it as part of their picture",
    notEnforcedByJob:
      "No period of its own: kept as long as the book. The rows and files go with the book (cascade), the child (childAssets in childDeletion.ts) and the family, or through deletePaperDrawing; leftover R2 objects go through the deleted-media rule.",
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
    // SS-72: voice typing. The clip is held in the Worker's memory for the
    // one request that turns it into words (Azure AI Speech's real-time
    // recognition, which keeps no audio or text), then dropped: no R2
    // object, no D1 row, no log. The words reach the page only when the
    // child adds them, and are then the page's words. INTERIM, pending
    // attorney review.
    id: "voice_typing",
    data: "Your child’s voice while they use voice typing, and the words it is turned into",
    keptFor: "Not kept. The sound exists only for the seconds it takes to turn it into words",
    deletion: "Never stored by us or by the speech provider. The words go on the page only if your child adds them, and are then kept like typed words",
    notEnforcedByJob:
      "Never stored, so there is nothing to delete: the voice endpoint holds the clip in memory for one request, writes no R2 object, D1 row or log of the audio or words, and the speech vendor is called only in its real-time mode, which keeps neither.",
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
    notEnforcedByJob:
      "No period of its own: kept until the parent deletes it. deleteChildProfile (privacy dashboard) deletes it at once, with its pages, books and files; leftover R2 objects go through the deleted-media rule.",
  },
  {
    // SS-115: a parent's deletion on the privacy dashboard deletes the rows at
    // once; the files in storage follow straight away, or, if storage fails,
    // in the nightly retry. The sweep alerts on any older than the target.
    id: "deletion_requests",
    data: "Anything you delete yourself (a child’s profile, their books and drawings)",
    keptFor: "Removed from the app at once",
    deletion: "Gone from storage within 7 days, and always within 30 days, apart from backups",
  },
  {
    // SS-165: deleting the whole account from the privacy dashboard. What it
    // keeps, and for how long, is `accountDeletionKeeps` above.
    id: "account_deletion",
    data: "Your whole account, when you delete it",
    keptFor: "Removed from the app at once. We keep only your consent records and our audit log (no child content) for 3 years, and order records for 7 years after each order, for tax",
    deletion:
      "Everything about your children, their books and drawings, your parent account and sign-ins are deleted at once; files leave our storage within 7 days, always within 30, and backups within 30 days. The kept records are deleted automatically when their time is up",
  },
  {
    // SS-166: the "Download everything" ZIP on the privacy dashboard, made
    // only when a parent asks for it, behind the grown-up PIN.
    id: "data_exports",
    data: "The download of your children’s data with their drawings and recordings (a ZIP file, made only when you ask for it)",
    keptFor: "Until you download it, and never more than 24 hours",
    deletion: "Deleted as soon as your download finishes, or automatically after 24 hours",
  },
  {
    // SS-104: the PDF of an approved book, made only when a parent asks for
    // it, behind the grown-up PIN.
    id: "book_pdfs",
    data: "The PDF of an approved book (made only when you ask for one)",
    keptFor: "Never more than 24 hours, and no longer once the book changes",
    deletion: "Deleted automatically after 24 hours, as soon as the book changes, or with the book",
  },
  {
    // SS-103: the record of a family share link: which book, a scrambled
    // form of the link (SHA-256), and dates; and when it was opened, with the
    // kind of device and browser (SS-105), never who opened it. The shared copy itself is never
    // stored: the page is built from the book each time.
    id: "share_links",
    data: "The private share links you make for a book (which book, when the link was made and when it runs out; the link itself only as a scrambled code), and when each link was opened, with the kind of device and browser but never who opened it. Not the book: no extra copy is made",
    keptFor: "7 days, or until you turn the link off",
    deletion: "The link stops working at once. Its record is deleted automatically within a few hours, and always with the book. Turning share links off, or withdrawing your consent, ends every link",
  },
  {
    id: "ai_use_log",
    data: "The record of AI help and voice typing in a book (which helper, which page, which model, when; never the content)",
    keptFor: "As long as the book",
    deletion: "Deleted with the book",
    notEnforcedByJob:
      "No period of its own: the rows cascade (ON DELETE CASCADE) from the book, the page, the child and the family, so they go with whatever deletes those.",
  },
  {
    // SS-86: Magic Polish versions of a child's drawing (SS-83), in D1 and R2.
    // The original is the child's drawing and follows the book's rows above.
    id: "ai_versions",
    data: "AI versions of your child’s drawings (Magic Polish). Your child’s original drawing is always kept",
    keptFor: "The version in the book: as long as the book. The others: 30 days after they were made or taken out of the book",
    deletion: "Deleted automatically, and always with the book or the drawing they were made from",
  },
  {
    // SS-90: a grown-up's suggestions on a page. Only open ones are stored;
    // taking or dismissing one deletes it.
    id: "suggestions",
    data: "Suggestions grown-ups leave on a page (new words or a note), until your child takes or dismisses them",
    keptFor: "Until it’s taken or dismissed, and never longer than the page",
    deletion: "Deleted as soon as it’s taken or dismissed, and with the page, the book or the grown-up’s account",
  },
  {
    // SS-121: the book's live editing room (a Durable Object): the shared
    // working copy of the book's words while people edit together, and its
    // version snapshots. Not a copy kept for anything else: the book's pages
    // in D1 stay the book. The nightly sweep wipes the room of every deleted
    // book or page (the outbox the deleting batch fills); a room also wipes
    // itself when it finds its book gone. INTERIM, pending attorney review.
    id: "live_editing",
    data: "The live copy of a book’s words while you write it together, and its saved versions (so a mistake can be undone)",
    keptFor: "As long as the book, and only the 50 most recent versions",
    deletion: "Deleted with the book (or with the page, or the child it belongs to), within a day. Older versions are replaced automatically",
  },
  {
    // SS-76: page version history, in D1 (`page_version`) and, for earlier
    // drawings, R2. The nightly `page-versions` rule deletes versions past
    // their age or count; the rows cascade with the page, book and family,
    // and a child's deletion takes the versions holding their work.
    // INTERIM, pending attorney review.
    id: "page_versions",
    data: "Earlier versions of each page (its words, layout and drawing), so your child can go back to one",
    keptFor: "90 days after each was saved, and only the 20 most recent of each page",
    deletion: "Deleted automatically, and always with the page, the book or the child whose work it holds",
  },
  {
    // SS-75: the family's character library, in D1 (`character`) and R2
    // (each picture a family-level `drawing` asset). The nightly `characters`
    // rule deletes saves whose picture never arrived; child deletion takes
    // the characters drawn by or saved by that child, and the account and
    // inactive-account deletions take every family asset. INTERIM, pending
    // attorney review.
    id: "characters",
    data: "Characters saved to reuse across your family’s books (a drawing, or part of one, your child or you picked)",
    keptFor: "Until your child or you remove it, and never longer than your account",
    deletion: "Deleted with the child whose drawing it is, or with your account (also after 24 months with no grown-up sign-in). Pages it was placed on keep it as part of their picture",
  },
  {
    // SS-34: payload logging is off, so the gateway logs request details
    // (model, provider, status, tokens, duration, feature) and never
    // prompts or outputs. SS-168: the jobs Worker deletes every entry older
    // than `aiGatewayLogDays` each night through the AI Gateway logs API
    // (workers/jobs/src/handlers/ai-gateway-logs-cron.ts); the gateway's
    // 10,000-entry cap (oldest deleted first) stays as a backstop.
    id: "ai_request_logs",
    data: "Our AI gateway’s request logs",
    keptFor: "Content is never logged; request details for 30 days",
    deletion: "Deleted automatically",
  },
  {
    // SS-34: the per-family and per-child AI rate-limit counters. One-minute
    // windows; a window is useless once it ends, so each nightly retention
    // sweep deletes every window that has ended. None outlives the next sweep.
    id: "ai_rate_limits",
    data: "Counts of AI helper and voice typing use per minute, to stop overuse (IDs and counts only, never content)",
    keptFor: "Until the next nightly clean-up, about a day at most",
    deletion: "Every finished count is deleted automatically each night",
  },
  {
    // SS-115 (SS-64, SS-65): kid-mode sign-ins, PIN attempts and grown-up
    // unlocks. IDs and times only; each sweep deletes what has expired.
    id: "sign_in_records",
    data: "Sign-in records: kid-mode sign-ins and PIN attempts (IDs and times only)",
    keptFor: "Until they expire: PIN attempts 15 minutes, a sign-in until its session ends",
    deletion: "Everything expired is deleted automatically each night",
  },
  {
    id: "moderation_flags",
    data: "Safety flags on content",
    keptFor: "12 months after the flag is resolved, or 24 months after it was raised if it is never resolved",
    // SS-173: a parent's keep for a private print (who, when, the field
    // revision; no text) is stored on the flag and goes with it.
    // SS-110: a book whose unresolved flag the backstop deletes keeps a
    // `needs_review` hold (no content) until a reviewer clears it; the hold
    // goes with the book.
    deletion:
      "Deleted automatically, unless the law requires us to keep it. If a flag is deleted before anyone reviewed it, the book keeps only a note that it still needs a check (no content), until our team has looked at it",
  },
  {
    // SS-167: staff set a legal hold with a reason code and an expiry
    // (packages/policy legalHold.ts); the nightly retention sweep ends it
    // when it expires, and normal deletion resumes that night. INTERIM,
    // pending attorney review.
    id: "safety_holds",
    data: "Information we must keep for a legal reason: material reported to NCMEC or child protective services, or covered by a law-enforcement preservation request or a lawsuit",
    keptFor:
      "While the hold lasts: 1 year from a report to NCMEC (18 U.S.C. §2258A(h)); 90 days for a law-enforcement preservation request, renewable once for 90 more (18 U.S.C. §2703(f)); otherwise as long as the legal matter requires",
    deletion:
      "A hold pauses normal deletion; when it ends, normal deletion resumes automatically. The record that a hold existed (dates only, no content) is deleted 3 years after it ends",
  },
  {
    // SS-97: the interior and cover PDFs in R2 (asset kind `print_pdf`).
    // INTERIM, pending attorney review (Confluence 6750209, SS-115 schedule:
    // "ours: 60 days after delivery"). The `print-files` rule deletes them.
    id: "print_files",
    data: "The print files (PDFs) of a book you order",
    keptFor:
      "Ours: 60 days after delivery, for reprint claims (90 days after shipping if no delivery is recorded); 30 days after an order is cancelled or fails. Our print partner’s: at most 30 days after shipping",
    deletion: "Deleted automatically, and always with the book, or when you delete your child’s profile or your account",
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
    notEnforcedByJob:
      "Not in our database: Workers Logs retention is the platform’s (at most 30 days), and every line is scrubbed (packages/observability).",
  },
  {
    id: "backups",
    data: "Backups",
    keptFor: "30 days",
    deletion: "They roll off; if we ever restore one, we delete again what you had deleted",
  },
];

/**
 * Retention of parents' own records outside our database that the
 * children's schedule above doesn't cover (SS-180). Parent-only data (no
 * child information), so not part of the direct notice (`retentionSchedule`
 * is the children's §312.10 schedule); it belongs in the online privacy
 * notice once that covers parent records. Enforced by the nightly retention
 * sweep like the rows above. INTERIM, pending attorney review.
 */
export const parentRecordSchedule: readonly RetentionRow[] = [
  {
    // SS-180: Plunk (packages/email) keeps a contact per recipient until we
    // delete it, and the email records (recipient, subject, sender, time,
    // delivery events) indefinitely; deleting the contact deletes those
    // records too (Plunk's AGPL source: Email and Event cascade from
    // Contact). The `email-contacts` rule deletes the contact through
    // Plunk's API, from the `email_contact` outbox. See docs/email.md.
    id: "parent_email_contacts",
    data: "Your email address and the record of the account emails we sent you (subject, time, delivery), at our email provider. Never anything about your children",
    keptFor: "Until 24 months after the last email we sent you, or until you delete your account",
    deletion: "Deleted automatically at our email provider: the night after you delete your account, or once 24 months pass with no email to you",
  },
];
