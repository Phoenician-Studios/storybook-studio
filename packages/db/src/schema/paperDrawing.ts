import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { id, timestamp } from "./columns";
import { asset, book } from "./book";
import { childProfile, family } from "./family";

/**
 * A photo or scan of a paper drawing (SS-74, product plan §3.3), uploaded to
 * a book. Three files, each an `asset` of the book in R2, served only through
 * signed URLs:
 *
 * - `raw_asset_id`: the bytes as they arrived (kind `upload`, under `raw/`,
 *   `held`). Deleted once processed (or within 24 hours when processing
 *   fails or never runs: the nightly `raw_uploads` rule). Never shown.
 * - `original_asset_id`: the photo kept as it was, upright, with every
 *   metadata block (EXIF, GPS location, XMP, comments) removed. The child's
 *   own drawing, so it is always kept next to the cleaned-up one.
 * - `cleaned_asset_id`: the cleaned-up picture (cropped, background cleaned,
 *   colours boosted, de-skewed), or null when clean-up didn't run (the
 *   child's AI level is Off, or clean-up failed).
 *
 * Both kept files are kind `drawing` and start `held` (SS-107): nobody sees
 * them, and they can't be placed on a page, until image moderation passes
 * them. Nothing here recognizes or detects faces.
 *
 * `child_profile_id` is the child whose drawing it is: the child who
 * uploaded it, or, when a grown-up uploads it, the child credited with the
 * page's picture (null if none). Deleting that child deletes the row and its
 * files (`childAssets`). Deleting the kept original deletes the row; the
 * code that deletes it deletes the cleaned file in the same batch.
 *
 * No name, file name or other text: only IDs and times.
 */
export const paperDrawing = sqliteTable(
  "paper_drawing",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    rawAssetId: text("raw_asset_id")
      .unique()
      .references(() => asset.id, { onDelete: "set null" }),
    originalAssetId: text("original_asset_id")
      .unique()
      .references(() => asset.id, { onDelete: "cascade" }),
    cleanedAssetId: text("cleaned_asset_id")
      .unique()
      .references(() => asset.id, { onDelete: "set null" }),
    childProfileId: text("child_profile_id").references(() => childProfile.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at")
      .notNull()
      .$defaultFn(() => new Date()),
    /** When processing stored the kept files, else null (still uploading or processing). */
    processedAt: timestamp("processed_at"),
  },
  (t) => [index("paper_drawing_book_idx").on(t.bookId, t.createdAt), index("paper_drawing_child_idx").on(t.childProfileId)],
);
