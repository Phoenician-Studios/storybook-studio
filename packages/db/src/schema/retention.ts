import { sql } from "drizzle-orm";
import { check, index, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { id, oneOf, timestamp } from "./columns";
import { withdrawalDeletionStatuses } from "./enums";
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
    /** When the parent was told the deletion is done. */
    doneNoticeAt: timestamp("done_notice_at"),
    /**
     * The `media_deletion.request_id` of the R2 keys the deletion queued. The
     * "done" email waits until none of them is left in the queue, so a parent
     * is never told it's done while drawings are still in storage.
     */
    mediaRequestId: text("media_request_id"),
  },
  (t) => [
    uniqueIndex("withdrawal_deletion_one_scheduled").on(t.familyId).where(sql`${t.status} = 'scheduled'`),
    index("withdrawal_deletion_due_idx").on(t.status, t.deleteAfter),
    check("withdrawal_deletion_status_check", oneOf(t.status, withdrawalDeletionStatuses)),
  ],
);
