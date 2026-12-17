import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { id, timestamp } from "./columns";
import { asset } from "./book";
import { childProfile, family } from "./family";

/**
 * A character in the family's library (SS-75, product plan §3.3): a drawing,
 * or part of one, saved once to place again on any page of the family's
 * books. Not AI: the picture is the drawing's own pixels, never a face or a
 * photo. Placing it on a page draws it into that page's picture, so a page
 * keeps it even if the character is later removed.
 *
 * - The picture is a family-level `asset` (kind `drawing`, no book) in R2,
 *   served only through signed URLs. Deleting the asset deletes this row.
 * - `child_profile_id` is the child whose drawing it is: the child who saved
 *   it, or the child credited with the picture it was cut from. Deleting that
 *   child deletes the character (`childAssets` in childDeletion.ts).
 * - No name or other text: only IDs and the time it was saved.
 *
 * Retention (packages/policy retention.ts, `characters`): until a parent or
 * the child removes it, the child is deleted or the account is deleted
 * (also after 24 months with no grown-up sign-in). One whose picture never
 * finished uploading is deleted by the nightly `characters` rule.
 */
export const character = sqliteTable(
  "character",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    assetId: text("asset_id")
      .notNull()
      .unique()
      .references(() => asset.id, { onDelete: "cascade" }),
    childProfileId: text("child_profile_id").references(() => childProfile.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at")
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [index("character_family_idx").on(t.familyId, t.createdAt), index("character_child_idx").on(t.childProfileId)],
);
