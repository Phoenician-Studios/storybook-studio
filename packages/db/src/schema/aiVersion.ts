import { sql } from "drizzle-orm";
import { check, index, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { id, oneOf, timestamp } from "./columns";
import { aiVersionFeatures, aiVersionSlots } from "./enums";
import { family } from "./family";
import { asset, book, page } from "./book";

/**
 * An AI version of a page's picture (SS-86): a released, moderated and
 * labelled Magic Polish output (SS-83), stored next to the child's original,
 * never over it. The original stays `page.drawing_asset_id`; nothing here
 * changes it. The page shows an AI version only while one is chosen
 * (`chosen_at`) and it was made from the page's current original
 * (`source_asset_id`). Undo clears `chosen_at`.
 *
 * A page picture (SS-237) is stored the same way but was made from the page's
 * words: its `source_asset_id` is the drawing the page had when it was asked
 * for, or null when it had none (src/access/currentVersion.ts).
 *
 * - `asset_id`: the AI image, an `asset` row of kind `drawing` with the
 *   page's book, so book, family and child deletions take it (and queue its
 *   R2 object) like any book file. Deleting the asset deletes this row.
 * - `source_asset_id`: the child's original it was made from. Set to null
 *   if the original goes; `page_id` is set to null if the page goes. Either
 *   way a Magic Polish version is never shown again, and the nightly `ai-versions` rule
 *   deletes it with its file. A version row is only ever deleted with its
 *   own asset (or its book or family), so no AI file is left behind.
 * - Provenance (feature, provider, model, time) is kept for the label, the
 *   C2PA manifest and the print credit page (SS-117). Never a prompt.
 *
 * Retention (packages/policy retention.ts, `ai_versions`): a chosen version
 * is kept with its book; one not chosen goes `aiVersionUnchosenDays` after it
 * was made or last un-chosen (`idle_since`).
 */
export const aiVersion = sqliteTable(
  "ai_version",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    pageId: text("page_id").references(() => page.id, { onDelete: "set null" }),
    slot: text("slot", { enum: aiVersionSlots }).notNull(),
    assetId: text("asset_id")
      .notNull()
      .unique()
      .references(() => asset.id, { onDelete: "cascade" }),
    sourceAssetId: text("source_asset_id").references(() => asset.id, { onDelete: "set null" }),
    feature: text("feature", { enum: aiVersionFeatures }).notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    generatedAt: timestamp("generated_at").notNull(),
    chosenAt: timestamp("chosen_at"),
    idleSince: timestamp("idle_since").notNull(),
    createdAt: timestamp("created_at")
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [
    index("ai_version_page_idx").on(t.pageId, t.slot),
    index("ai_version_book_idx").on(t.bookId),
    index("ai_version_idle_idx").on(t.idleSince),
    index("ai_version_source_idx").on(t.sourceAssetId),
    uniqueIndex("ai_version_one_chosen_unique").on(t.pageId, t.slot).where(sql`${t.chosenAt} is not null`),
    check("ai_version_slot_check", oneOf(t.slot, aiVersionSlots)),
    check("ai_version_feature_check", oneOf(t.feature, aiVersionFeatures)),
    check("ai_version_not_its_own_source_check", sql`${t.assetId} <> ${t.sourceAssetId}`),
  ],
);
