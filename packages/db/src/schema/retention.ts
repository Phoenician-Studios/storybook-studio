import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { id, oneOf, timestamp } from "./columns";
import { book } from "./book";
import { accountDeletionStatuses, emailContactProviders, retentionWarningKinds, retentionWarningStages, withdrawalDeletionStatuses } from "./enums";
import { family } from "./family";

/**
 * R2 objects waiting to be deleted (SS-66). D1 rows are deleted at once, in
 * the same batch that queues their objects here; the request then deletes
 * the objects and these rows, and the nightly retention job
 * (`purgeDeletedMedia`) retries anything left. A key is a prefix and a random
 * UUID (access/media/keys.ts), so no child or content is linked. `request_id`
 * groups the keys one deletion queued, so that request can purge its own.
 * `family_id` is kept only so a legal hold set later still stops the purge
 * (SS-66); it has no foreign key, so it outlives the family row.
 */
export const mediaDeletion = sqliteTable(
  "media_deletion",
  {
    /** The R2 object key (a prefix and a random UUID). One row per object. */
    r2Key: text("r2_key").primaryKey(),
    requestId: text("request_id").notNull(),
    requestedAt: timestamp("requested_at")
      .notNull()
      .$defaultFn(() => new Date()),
    // Last, as migration 0007 adds it: insert().select() follows this order.
    familyId: text("family_id"),
  },
  (t) => [index("media_deletion_request_idx").on(t.requestId), index("media_deletion_requested_idx").on(t.requestedAt)],
);

/**
 * A family's child data waiting to be deleted after the parent withdrew
 * verifiable parental consent (SS-66). Written in the same batch as the
 * withdrawal; cancelled in the same batch as a new consent; completed by the
 * nightly retention job once `delete_after` has passed, unless the family is
 * on legal hold. IDs and times only. At most one `scheduled` row per family.
 */
export const withdrawalDeletion = sqliteTable(
  "withdrawal_deletion",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    status: text("status", { enum: withdrawalDeletionStatuses }).notNull().default("scheduled"),
    withdrawnAt: timestamp("withdrawn_at").notNull(),
    deleteAfter: timestamp("delete_after").notNull(),
    /** When the day-1 and day-23 reminders went out (null until then). */
    firstReminderAt: timestamp("first_reminder_at"),
    finalReminderAt: timestamp("final_reminder_at"),
    cancelledAt: timestamp("cancelled_at"),
    completedAt: timestamp("completed_at"),
    /**
     * When the parent was told the deletion is done. The email waits until
     * no R2 key of the family is left in `media_deletion`, so a parent is
     * never told it's done while drawings are still in storage.
     */
    doneNoticeAt: timestamp("done_notice_at"),
  },
  (t) => [
    uniqueIndex("withdrawal_deletion_one_scheduled").on(t.familyId).where(sql`${t.status} = 'scheduled'`),
    index("withdrawal_deletion_due_idx").on(t.status, t.deleteAfter),
    check("withdrawal_deletion_status_check", oneOf(t.status, withdrawalDeletionStatuses)),
  ],
);

/**
 * A warning before a retention deletion (SS-115): the durable outbox of the
 * emails, and what the parent dashboard shows. A deletion only happens once
 * its warning has been recorded for at least `minimumWarningDays`
 * (packages/policy). IDs and times only: no title, no child, no address.
 *
 * - `untouched_draft`: one per draft (`book_id`), stage `draft_11_months`.
 * - `inactive_account`: per family, stages `account_60_days` and `account_30_days`.
 *
 * A warning made stale by activity (the draft was edited, a grown-up signed
 * in) is deleted by the next sweep, so a later warning starts afresh. Rows
 * cascade with the book and the family.
 */
export const retentionWarning = sqliteTable(
  "retention_warning",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    bookId: text("book_id").references(() => book.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: retentionWarningKinds }).notNull(),
    stage: text("stage", { enum: retentionWarningStages }).notNull(),
    recordedAt: timestamp("recorded_at").notNull(),
    /** The earliest the deletion can happen: shown to the parent. */
    deletesAfter: timestamp("deletes_after").notNull(),
    /** When the email went out; NULL while it waits in the outbox. */
    emailedAt: timestamp("emailed_at"),
  },
  (t) => [
    uniqueIndex("retention_warning_book_stage_unique").on(t.bookId, t.stage).where(sql`${t.bookId} is not null`),
    uniqueIndex("retention_warning_family_stage_unique").on(t.familyId, t.stage).where(sql`${t.bookId} is null`),
    index("retention_warning_family_idx").on(t.familyId),
    index("retention_warning_outbox_idx").on(t.emailedAt),
    check("retention_warning_kind_check", oneOf(t.kind, retentionWarningKinds)),
    check("retention_warning_stage_check", oneOf(t.stage, retentionWarningStages)),
    check("retention_warning_book_check", sql`(${t.kind} = 'untouched_draft') = (${t.bookId} is not null)`),
  ],
);

/**
 * A parent's request to delete the whole family account (SS-165). Written,
 * on its own, before the deletion runs, so a request survives a failure part
 * way through or a legal hold: the nightly retention job finishes every
 * `pending` one (`resumeAccountDeletions`). The deletion's own batch marks it
 * `completed` last, and every statement in that batch re-checks that it is
 * still pending and the family isn't on legal hold.
 *
 * Once completed, it marks the family row as a closed account: what the
 * account keeps (packages/policy `accountDeletionKeeps`: consent records, the
 * audit log, order records) hangs off that row until the `closed-accounts`
 * rule deletes it, and this row with it (cascade). IDs and times only: no
 * name, email or reason.
 */
export const accountDeletion = sqliteTable(
  "account_deletion",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    status: text("status", { enum: accountDeletionStatuses }).notNull().default("pending"),
    requestedAt: timestamp("requested_at").notNull(),
    completedAt: timestamp("completed_at"),
  },
  (t) => [
    uniqueIndex("account_deletion_one_per_family").on(t.familyId),
    index("account_deletion_status_idx").on(t.status, t.completedAt),
    check("account_deletion_status_check", oneOf(t.status, accountDeletionStatuses)),
  ],
);

/**
 * Every parent address we have emailed through a provider that keeps a
 * contact per recipient (SS-180, Plunk), so the contact can be deleted there
 * with the email and event records the provider keeps on it. Written before
 * each send (`recordEmailContact`), so no contact exists at the provider
 * without a row here. The row is the outbox: the nightly `email-contacts`
 * rule deletes the provider's contact, then the row, when the account was
 * deleted (`delete_requested_at`, set in the account deletion's batch), when
 * no parent account has the address any more, or when no email has gone to
 * it for `retentionPeriods.emailContactIdleDays` (24 months).
 *
 * Holds the parent's address (lowercased), never anything about a child, and
 * only until the provider's contact is gone. No foreign key: it must outlive
 * the parent row it came from. `attempts` and `last_error_code` (a provider
 * code, never a message) show a deletion that keeps failing.
 */
export const emailContact = sqliteTable(
  "email_contact",
  {
    id: id(),
    email: text("email").notNull(),
    provider: text("provider", { enum: emailContactProviders }).notNull(),
    lastEmailedAt: timestamp("last_emailed_at").notNull(),
    deleteRequestedAt: timestamp("delete_requested_at"),
    attempts: integer("attempts").notNull().default(0),
    lastAttemptAt: timestamp("last_attempt_at"),
    lastErrorCode: text("last_error_code"),
  },
  (t) => [
    uniqueIndex("email_contact_email_idx").on(t.email),
    index("email_contact_last_emailed_idx").on(t.lastEmailedAt),
    check("email_contact_provider_check", oneOf(t.provider, emailContactProviders)),
    check("email_contact_email_lower_check", sql`${t.email} = lower(${t.email})`),
  ],
);
