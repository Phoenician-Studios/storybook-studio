import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { id, timestamp } from "./columns";
import { family } from "./family";

/**
 * A parent's download ZIP (SS-166): the JSON export plus the children's
 * drawings and recordings, stored in R2 under `export/` for one download.
 * Deleted with its object as soon as the download finishes, and by the
 * nightly retention job once downloaded or past `expires_at` (24 hours,
 * `retentionPeriods.dataExportHours`). Any deletion of the family's child
 * data deletes it too. IDs, sizes and times only: no names, no content.
 */
export const dataExport = sqliteTable(
  "data_export",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    /** The R2 object key: `export/` and a random UUID, nothing else. */
    r2Key: text("r2_key").notNull().unique(),
    byteSize: integer("byte_size").notNull(),
    createdAt: timestamp("created_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    /** When the download finished (null until then). The row and object go straight after. */
    downloadedAt: timestamp("downloaded_at"),
  },
  (t) => [
    index("data_export_family_idx").on(t.familyId),
    index("data_export_expires_idx").on(t.expiresAt),
    check("data_export_byte_size_check", sql`${t.byteSize} > 0`),
  ],
);
