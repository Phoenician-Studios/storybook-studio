import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { timestamp } from "./columns";

/**
 * R2 objects waiting to be deleted (SS-66). D1 rows are deleted at once, in
 * the same batch that queues their objects here; the request then deletes
 * the objects and these rows, and the nightly retention job
 * (`purgeDeletedMedia`) retries anything left. Holds R2 keys only: a key is a
 * prefix and a random UUID (access/media/keys.ts), so no family, child or
 * content is linked. `request_id` groups the keys one deletion queued, so
 * that request can purge its own.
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
  },
  (t) => [index("media_deletion_request_idx").on(t.requestId), index("media_deletion_requested_idx").on(t.requestedAt)],
);
