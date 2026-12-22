import type { SystemActor } from "@storybook-studio/policy";
import {
  checkDeletionWindow,
  createDatabase,
  deleteEmailContacts,
  type EmailContactDeleter,
  expireLegalHolds,
  purgeDeletedMedia,
  purgeExpiredPrintFiles,
  purgeExpiredAiQuota,
  purgeExpiredSessions,
  purgeWaitlist,
  purgeIdleAiVersions,
  purgePageVersions,
  purgeInactiveAccounts,
  purgeLegalHoldRecords,
  purgeNarrationOff,
  purgeRawUploads,
  purgeResolvedModerationFlags,
  purgeDecidedSuggestions,
  purgeUnfinishedCharacters,
  purgeStaffAuthRecords,
  purgeUntouchedDrafts,
  purgeWithdrawnChildData,
  purgeClosedAccounts,
  purgeDataExports,
  purgeBookPdfs,
  purgeShareLinks,
  recordRetentionWarnings,
  resumeAccountDeletions,
  sendRetentionWarningEmails,
  sendWithdrawalReminders,
  type D1Client,
  type EmailSender,
} from "@storybook-studio/db/access";
import { purgeDeletedBookRooms, type BookRoomPurger } from "@storybook-studio/db/access/book-room";
import { recordRetentionMetric } from "@storybook-studio/observability";
import type { JobContext, JobHandler } from "../consumer";
import { contactDeleterFor, emailSenderFor, mailerFor, type Mailer } from "../email";
import type { Env } from "../runtime";
import { errorName } from "../log";

// The nightly retention sweep (SS-33). The cron (retention-cron.ts) enqueues
// one `retention.sweep` message a night; this handler runs every registered
// rule. Each rule goes through @storybook-studio/db/access as the retention
// system actor, which the policy confines to its retention actions
// (`systemJobActions.retention`), never D1 directly. SS-66 added the
// withdrawal deletion and the media queue, SS-34 the AI rate-limit windows;
// SS-115 adds a rule for every other row of the published schedule
// (packages/policy retention.ts) that has a time limit. Each rule names the
// rows it enforces; a test fails if a row has neither a rule nor a written
// reason (`notEnforcedByJob`).
//
// A failing rule fails the sweep, so the message retries and, after the last
// retry, lands in the DLQ and alerts: deletion is never skipped silently.
// Every rule's counts go to Workers Analytics Engine (RETENTION_METRICS, no
// IDs), so a rule that quietly stops deleting shows up as a flat line.

export interface RetentionRuleResult {
  /** Records or objects deleted in this run. */
  readonly deleted: number;
  /** Warnings recorded or emails sent. */
  readonly warned?: number;
  /** Due but kept: legal hold, or emails waiting for a sender. */
  readonly held?: number;
  /** Files left for the next night, or deletions past their target. */
  readonly pending?: number;
}

/** A row id of the published retention schedule, or of the internal staff schedule (packages/policy). */
export type RetentionRowId = string;

export interface RetentionRule {
  /** Stable name for logs and monitoring, for example "untouched-drafts". */
  readonly name: string;
  /** The rows of the published schedule this rule enforces. */
  readonly enforces: readonly RetentionRowId[];
  run(ctx: JobContext): Promise<RetentionRuleResult>;
}

export class RetentionRuleFailedError extends Error {
  override name = "RetentionRuleFailedError";
}

export class ReminderSendFailedError extends Error {
  override name = "ReminderSendFailedError";
}

export class WarningSendFailedError extends Error {
  override name = "WarningSendFailedError";
}

export class EmailContactDeleteFailedError extends Error {
  override name = "EmailContactDeleteFailedError";
}

/** The retention job as the policy sees it. Built here, never from a message. */
export const retentionActor: SystemActor = { kind: "system", job: "retention" };

function accessFor(ctx: JobContext) {
  // The binding is the Workers D1Database; runtime.ts types it opaquely.
  return { db: createDatabase(ctx.env.DB as D1Client), actor: retentionActor };
}

/**
 * End legal holds whose expiry has passed (SS-167), so every deletion they
 * paused resumes in this same sweep: the rule runs first. Then delete the
 * records of holds that ended 3 years ago (IDs, codes and dates only). Logs
 * counts only, never a family or a reason code: nothing about a report
 * leaves the database.
 */
export const legalHoldExpiryRule: RetentionRule = {
  name: "legal-hold-expiry",
  enforces: ["safety_holds"],
  async run(ctx) {
    const access = accessFor(ctx);
    const r = await expireLegalHolds(access);
    const purged = await purgeLegalHoldRecords(access);
    if (r.expired > 0) ctx.log.log("info", "retention.legal_hold.expired", { holds: r.expired, released: r.released, stillHeld: r.stillHeld });
    return { deleted: purged, held: r.stillHeld };
  },
};

/**
 * Finish parents' whole-account deletions left pending (SS-165): a request a
 * legal hold paused, once the hold has ended (this rule runs right after the
 * legal-hold expiry, so the same night), or one that failed part way. A
 * request still on hold is counted (warn, counts only) and checked again the
 * next night.
 */
export const accountDeletionsRule: RetentionRule = {
  name: "account-deletions",
  enforces: ["account_deletion"],
  async run(ctx) {
    const r = await resumeAccountDeletions(accessFor(ctx), { bucket: ctx.env.MEDIA });
    if (r.held > 0) ctx.log.log("warn", "retention.account_deletion.held", { accounts: r.held });
    if (r.filesPending > 0) ctx.log.log("warn", "retention.account_deletion.files_pending", { files: r.filesPending });
    return { deleted: r.deleted, held: r.held, pending: r.filesPending };
  },
};

/**
 * What closed accounts kept (SS-165, `accountDeletionKeeps`): consent records
 * and the audit log 3 years after the account was deleted, order records 7
 * years after the order, then the empty family row. Skips legal holds.
 */
export const closedAccountsRule: RetentionRule = {
  name: "closed-accounts",
  enforces: ["consent_records", "account_deletion"],
  async run(ctx) {
    const r = await purgeClosedAccounts(accessFor(ctx));
    return { deleted: r.records + r.families, held: r.held };
  },
};

/**
 * Delete all the child data of families whose consent withdrawal is 30 days
 * old (SS-66), unless they gave consent again or are on legal hold. A held
 * family is logged (warn, counts only) and checked again the next night.
 */
export const withdrawalDeletionRule: RetentionRule = {
  name: "withdrawal-deletions",
  enforces: ["withdrawn_consent"],
  async run(ctx) {
    const result = await purgeWithdrawnChildData(accessFor(ctx), { bucket: ctx.env.MEDIA });
    if (result.held > 0) ctx.log.log("warn", "retention.withdrawal.held", { families: result.held });
    if (result.filesPending > 0) ctx.log.log("warn", "retention.withdrawal.files_pending", { files: result.filesPending });
    return { deleted: result.children };
  },
};

/**
 * The day-1 and day-23 reminders and the "deletion done" email (SS-66).
 * Fails safe without an email sender: nothing sent, a warning logged, the
 * deletion unaffected. A send that throws fails the rule, so it alerts and
 * the next attempt retries it.
 */
export function createWithdrawalReminderRule(senderFor: (env: Env) => EmailSender | undefined = emailSenderFor): RetentionRule {
  return {
    name: "withdrawal-reminders",
    enforces: ["withdrawn_consent"],
    async run(ctx) {
      const result = await sendWithdrawalReminders(accessFor(ctx), senderFor(ctx.env));
      if (result.skipped > 0) ctx.log.log("warn", "retention.reminder.skipped", { emails: result.skipped, reason: "email_not_configured" });
      if (result.failed > 0) throw new ReminderSendFailedError(`${result.failed} reminder email(s) failed`);
      return { deleted: 0 };
    },
  };
}

/**
 * Delete the R2 objects of rows already deleted (SS-66): what a parent's
 * deletion couldn't remove from R2 at once. Fails on any R2 or D1 error, so
 * the sweep retries and alerts.
 */
export const deletedMediaRule: RetentionRule = {
  name: "deleted-media",
  enforces: ["deletion_requests"],
  async run(ctx) {
    return { deleted: await purgeDeletedMedia(accessFor(ctx), ctx.env.MEDIA) };
  },
};

/**
 * Delete the parents' download ZIPs (SS-166) that were downloaded or are 24
 * hours old, object and row: normally the download deletes its ZIP at once,
 * so this catches a download that never finished or a delete that failed.
 * Skips families on legal hold (counted as held). Fails on any R2 or D1
 * error, so the sweep retries and alerts.
 */
export const dataExportsRule: RetentionRule = {
  name: "data-exports",
  enforces: ["data_exports"],
  async run(ctx) {
    const r = await purgeDataExports(accessFor(ctx), ctx.env.MEDIA);
    return { deleted: r.deleted, held: r.held };
  },
};

/**
 * Delete the parents' screen PDFs of books (SS-104) that are 24 hours old,
 * out of date (the book changed or isn't approved any more) or failed,
 * object and row. Runs every hour with the ZIP clean-up, and in the nightly
 * sweep. Skips families on legal hold (counted as held). Fails on any R2 or
 * D1 error, so the run retries and alerts.
 */
export const bookPdfsRule: RetentionRule = {
  name: "book-pdfs",
  enforces: ["book_pdfs"],
  async run(ctx) {
    const r = await purgeBookPdfs(accessFor(ctx), ctx.env.MEDIA);
    return { deleted: r.deleted, held: r.held };
  },
};

/**
 * Delete the records of family share links (SS-103) that can't work any
 * more: run out (7 days), turned off, or of an older version of the book.
 * The link itself stops at once; this only removes its row. Runs every hour
 * with the ZIP clean-up, and in the nightly sweep. Skips families on legal
 * hold (counted as held). Fails on a D1 error, so the run retries and alerts.
 */
export const shareLinksRule: RetentionRule = {
  name: "share-links",
  enforces: ["share_links"],
  async run(ctx) {
    const r = await purgeShareLinks(accessFor(ctx));
    return { deleted: r.deleted, held: r.held };
  },
};

/**
 * Parents' contacts at the email provider (SS-180, Plunk), with the email and
 * event records Plunk keeps on them: deleted through Plunk's API the night
 * after an account deletion marked them, once no parent account has the
 * address, or after 24 months with no email to it. Runs after the deletions
 * above, so an account resumed tonight loses its contacts tonight. A failed
 * call leaves the row for the next try and fails the rule, so the sweep
 * retries and alerts; contacts due with Plunk switched off also fail it.
 * Skips families on legal hold. Counts only in the log, never an address.
 */
export function createEmailContactsRule(deleterFor: (env: Env) => EmailContactDeleter | undefined = contactDeleterFor): RetentionRule {
  return {
    name: "email-contacts",
    enforces: ["parent_email_contacts"],
    async run(ctx) {
      const r = await deleteEmailContacts(accessFor(ctx), deleterFor(ctx.env));
      logHeld(ctx, "email-contacts", r.held, 0);
      if (r.failed > 0) {
        ctx.log.log("warn", "retention.email_contacts.failed", { failed: r.failed, deleted: r.deleted });
        throw new EmailContactDeleteFailedError(`${r.failed} email contact deletion(s) failed`);
      }
      return { deleted: r.deleted, held: r.held };
    },
  };
}

/** The rooms of the BOOK_ROOM binding, one Durable Object per book (`idFromName(bookId)`). */
export function bookRoomPurger(env: Env): BookRoomPurger {
  const room = (bookId: string) => env.BOOK_ROOM.get(env.BOOK_ROOM.idFromName(bookId));
  return {
    wipe: (bookId) => room(bookId).wipe(),
    removePages: (bookId, pageIds) => room(bookId).removePages(pageIds),
  };
}

/**
 * The live editing rooms of deleted books and pages (SS-121): D1 triggers
 * queue every deleted book and page, whatever deleted it (a child, a
 * withdrawal, an inactive account, the whole account, an untouched draft);
 * this rule wipes the book's Durable Object storage (its Yjs document and
 * every snapshot), or removes deleted pages from it, and empties the queue.
 * Runs after the deletions above, so tonight's go tonight. Skips families on
 * legal hold. Fails on any room or D1 error, so the sweep retries and alerts.
 */
export const bookRoomsRule: RetentionRule = {
  name: "book-rooms",
  enforces: ["live_editing"],
  async run(ctx) {
    const r = await purgeDeletedBookRooms(accessFor(ctx), bookRoomPurger(ctx.env));
    logHeld(ctx, "book-rooms", r.held, 0);
    return { deleted: r.wiped + r.trimmed, held: r.held };
  },
};

/**
 * Delete every AI rate-limit window that has ended (SS-34): IDs and counts
 * only, useless once their minute is over. Fails on a D1 error, so it alerts.
 */
export const aiQuotaWindowsRule: RetentionRule = {
  name: "ai-quota-windows",
  enforces: ["ai_rate_limits"],
  async run(ctx) {
    return { deleted: await purgeExpiredAiQuota(accessFor(ctx)) };
  },
};

/**
 * Record tonight's warnings before draft and inactivity deletions (SS-115),
 * and clear the ones activity made stale. Runs before the deletions, which
 * only act on warnings recorded at least `minimumWarningDays` earlier.
 */
export const retentionWarningsRule: RetentionRule = {
  name: "retention-warnings",
  enforces: ["untouched_drafts", "books_and_account"],
  async run(ctx) {
    const result = await recordRetentionWarnings(accessFor(ctx));
    return { deleted: result.stale, warned: result.drafts + result.accounts };
  },
};

/**
 * Email the warnings waiting in the outbox (SS-115). Fails safe without a
 * mailer (none is configured yet): nothing is sent, the warnings stay in the
 * outbox and on the dashboard, and a warning is logged. A send that throws
 * fails the rule, so it alerts and the next night retries it.
 */
export function createRetentionWarningEmailRule(mailer: (env: Env) => Mailer | undefined = mailerFor): RetentionRule {
  return {
    name: "retention-warning-emails",
    enforces: ["untouched_drafts", "books_and_account"],
    async run(ctx) {
      const result = await sendRetentionWarningEmails(accessFor(ctx), mailer(ctx.env));
      if (result.skipped > 0) ctx.log.log("warn", "retention.warning_email.skipped", { emails: result.skipped, reason: "email_not_configured" });
      if (result.failed > 0) throw new WarningSendFailedError(`${result.failed} warning email(s) failed`);
      return { deleted: 0, warned: result.sent, held: result.skipped };
    },
  };
}

function logHeld(ctx: JobContext, rule: string, held: number, filesPending: number): void {
  if (held > 0) ctx.log.log("warn", "retention.rule.held", { rule, held });
  if (filesPending > 0) ctx.log.log("warn", "retention.rule.files_pending", { rule, files: filesPending });
}

/** Drafts nobody has edited for 12 months, warned at least 30 days before (SS-115). */
export const untouchedDraftsRule: RetentionRule = {
  name: "untouched-drafts",
  enforces: ["untouched_drafts"],
  async run(ctx) {
    const r = await purgeUntouchedDrafts(accessFor(ctx), ctx.env.MEDIA);
    logHeld(ctx, "untouched-drafts", r.held, r.filesPending);
    return { deleted: r.deleted, held: r.held, pending: r.filesPending };
  },
};

/** Children's data and books of families with no grown-up sign-in for 24 months, warned first (SS-115). */
export const inactiveAccountsRule: RetentionRule = {
  name: "inactive-accounts",
  enforces: ["books_and_account"],
  async run(ctx) {
    const r = await purgeInactiveAccounts(accessFor(ctx), ctx.env.MEDIA);
    logHeld(ctx, "inactive-accounts", r.held, r.filesPending);
    return { deleted: r.deleted, held: r.held, pending: r.filesPending };
  },
};

/** Raw uploads past their `delete_after`, or never processed after 7 days (SS-115). */
export const rawUploadsRule: RetentionRule = {
  name: "raw-uploads",
  enforces: ["raw_uploads"],
  async run(ctx) {
    const r = await purgeRawUploads(accessFor(ctx), ctx.env.MEDIA);
    logHeld(ctx, "raw-uploads", r.held, r.filesPending);
    return { deleted: r.deleted, held: r.held, pending: r.filesPending };
  },
};

/** Narration recordings of families that turned narration off (SS-115). */
export const narrationOffRule: RetentionRule = {
  name: "narration-off",
  enforces: ["narration"],
  async run(ctx) {
    const r = await purgeNarrationOff(accessFor(ctx), ctx.env.MEDIA);
    logHeld(ctx, "narration-off", r.held, r.filesPending);
    return { deleted: r.deleted, held: r.held, pending: r.filesPending };
  },
};

/**
 * Page version history (SS-76): versions older than 90 days, and all but each
 * page's 20 most recent, with the earlier drawings nothing else uses. Files
 * and R2 objects. Before `ai-versions`, which then deletes AI versions made
 * from a drawing this deleted.
 */
export const pageVersionsRule: RetentionRule = {
  name: "page-versions",
  enforces: ["page_versions"],
  async run(ctx) {
    const r = await purgePageVersions(accessFor(ctx), ctx.env.MEDIA);
    logHeld(ctx, "page-versions", r.held, r.filesPending);
    return { deleted: r.deleted, held: r.held, pending: r.filesPending };
  },
};

/**
 * AI versions of pictures (SS-86): those not in the book for 30 days, and
 * any whose page or original drawing is gone. The child's original is never
 * touched. Files and R2 objects.
 */
export const aiVersionsRule: RetentionRule = {
  name: "ai-versions",
  enforces: ["ai_versions"],
  async run(ctx) {
    const r = await purgeIdleAiVersions(accessFor(ctx), ctx.env.MEDIA);
    logHeld(ctx, "ai-versions", r.held, r.filesPending);
    return { deleted: r.deleted, held: r.held, pending: r.filesPending };
  },
};

/**
 * Print files (SS-97): the interior and cover PDFs, 60 days after delivery,
 * 90 after shipping when no delivery was recorded, 30 after a cancellation,
 * and any no print job points at after a day. Files and R2 objects.
 */
export const printFilesRule: RetentionRule = {
  name: "print-files",
  enforces: ["print_files"],
  async run(ctx) {
    const r = await purgeExpiredPrintFiles(accessFor(ctx), ctx.env.MEDIA);
    logHeld(ctx, "print-files", r.held, r.filesPending);
    return { deleted: r.deleted, held: r.held, pending: r.filesPending };
  },
};

/** Moderation flags resolved over 12 months ago, or never resolved and over 24 months old (SS-115). */
export const moderationFlagsRule: RetentionRule = {
  name: "moderation-flags",
  enforces: ["moderation_flags"],
  async run(ctx) {
    const r = await purgeResolvedModerationFlags(accessFor(ctx));
    logHeld(ctx, "moderation-flags", r.held, 0);
    return { deleted: r.deleted, held: r.held };
  },
};

/** Suggestions taken or dismissed while their family was on legal hold, once the hold ends (SS-90). */
export const suggestionsRule: RetentionRule = {
  name: "suggestions",
  enforces: ["suggestions"],
  async run(ctx) {
    const r = await purgeDecidedSuggestions(accessFor(ctx));
    logHeld(ctx, "suggestions", r.held, 0);
    return { deleted: r.deleted, held: r.held };
  },
};

/**
 * The character library (SS-75): characters whose picture never finished
 * uploading, after 24 hours. The picture row and the character, R2 included.
 */
export const charactersRule: RetentionRule = {
  name: "characters",
  enforces: ["characters"],
  async run(ctx) {
    const r = await purgeUnfinishedCharacters(accessFor(ctx), ctx.env.MEDIA);
    logHeld(ctx, "characters", r.held, r.filesPending);
    return { deleted: r.deleted, held: r.held, pending: r.filesPending };
  },
};

/** Expired parent sessions, kid-mode sessions, tokens and PIN attempts (SS-115, SS-64, SS-65). */
export const signInRecordsRule: RetentionRule = {
  name: "sign-in-records",
  enforces: ["sign_in_records"],
  async run(ctx) {
    const r = await purgeExpiredSessions(accessFor(ctx));
    ctx.log.log("info", "retention.sign_in_records", { ...r });
    return { deleted: r.authSessions + r.childSessions + r.verifications + r.childSignInAttempts + r.grownUpUnlocks + r.grownUpAttempts };
  },
};

/**
 * Staff sign-in records (SS-171), the internal staff schedule
 * (packages/policy staffRetention.ts): expired staff sessions, challenges and
 * enrollment links, accounts disabled or never enrolled for 30 days, audit
 * events older than a year; and the god view trail (SS-190) a year after
 * each view ended. Counts only in the log.
 */
export const staffAuthRecordsRule: RetentionRule = {
  name: "staff-auth-records",
  enforces: ["staff_accounts", "staff_sessions", "staff_sign_in_audit", "staff_view_trail"],
  async run(ctx) {
    const r = await purgeStaffAuthRecords(accessFor(ctx));
    ctx.log.log("info", "retention.staff_auth_records", { ...r });
    return { deleted: r.sessions + r.challenges + r.enrollmentLinks + r.accounts + r.auditEvents + r.views };
  },
};

/**
 * The parent-only waitlist (SS-45), its own schedule (packages/policy
 * waitlist.ts): addresses never confirmed after 7 days, confirmed ones after
 * 24 months, and confirmation links past their 24 hours. Counts only in the
 * log, never an address.
 */
export const waitlistRule: RetentionRule = {
  name: "waitlist",
  enforces: ["waitlist"],
  async run(ctx) {
    const r = await purgeWaitlist(accessFor(ctx));
    ctx.log.log("info", "retention.waitlist", { ...r });
    return { deleted: r.unconfirmed + r.expired };
  },
};

/**
 * The deletion window (SS-115): files a deletion left in the queue past the
 * 7-day target alert (error level) every night until they're gone. The rows
 * themselves are deleted at once; this watches storage, the slow part.
 */
export const deletionWindowRule: RetentionRule = {
  name: "deletion-window",
  enforces: ["deletion_requests"],
  async run(ctx) {
    const r = await checkDeletionWindow(accessFor(ctx));
    if (r.overdue > 0) ctx.log.log("error", "retention.deletion.overdue", { files: r.overdue, queued: r.queued, alert: true });
    return { deleted: 0, pending: r.overdue };
  },
};

/**
 * The rules the sweep runs, in order: expired legal holds first (SS-167), so
 * the deletions they paused run tonight; account deletions a hold or a
 * failure left pending (SS-165); then the withdrawal deletions, so the
 * "done" email goes out the same night; the warnings before the deletions
 * that need them; the media purge and the deletion window last, to catch any
 * object an earlier rule couldn't delete.
 */
export const retentionRules: readonly RetentionRule[] = [
  legalHoldExpiryRule,
  accountDeletionsRule,
  withdrawalDeletionRule,
  createWithdrawalReminderRule(),
  retentionWarningsRule,
  createRetentionWarningEmailRule(),
  untouchedDraftsRule,
  inactiveAccountsRule,
  rawUploadsRule,
  narrationOffRule,
  pageVersionsRule,
  aiVersionsRule,
  printFilesRule,
  moderationFlagsRule,
  suggestionsRule,
  charactersRule,
  signInRecordsRule,
  staffAuthRecordsRule,
  waitlistRule,
  aiQuotaWindowsRule,
  closedAccountsRule,
  bookRoomsRule,
  dataExportsRule,
  bookPdfsRule,
  shareLinksRule,
  createEmailContactsRule(),
  deletedMediaRule,
  deletionWindowRule,
];

export function createRetentionHandler(rules: readonly RetentionRule[]): JobHandler<"retention"> {
  return async (job, ctx) => {
    const failed: string[] = [];
    let deleted = 0;
    for (const rule of rules) {
      try {
        const result = await rule.run(ctx);
        deleted += result.deleted;
        ctx.log.log("info", "retention.rule.completed", { jobId: job.jobId, rule: rule.name, deleted: result.deleted });
        recordRetentionMetric(
          ctx.env.RETENTION_METRICS,
          ctx.env.APP_ENV,
          { rule: rule.name, outcome: "completed", deleted: result.deleted, warned: result.warned ?? 0, held: result.held ?? 0, pending: result.pending ?? 0 },
          ctx.log,
        );
      } catch (error) {
        failed.push(rule.name);
        ctx.log.log("error", "retention.rule.failed", { jobId: job.jobId, rule: rule.name, error: errorName(error), alert: true });
        recordRetentionMetric(ctx.env.RETENTION_METRICS, ctx.env.APP_ENV, { rule: rule.name, outcome: "failed", deleted: 0, warned: 0, held: 0, pending: 0 }, ctx.log);
      }
    }
    ctx.log.log("info", "retention.sweep.completed", { jobId: job.jobId, scheduledTime: job.scheduledTime, rules: rules.length, failed: failed.length, deleted });
    if (failed.length > 0) throw new RetentionRuleFailedError(`${failed.length} retention rule(s) failed`);
  };
}

export const handleRetention: JobHandler<"retention"> = createRetentionHandler(retentionRules);
