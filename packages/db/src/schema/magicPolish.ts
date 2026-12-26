import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { id, oneOf, timestamp } from "./columns";
import { aiVersionFeatures, magicPolishRequestStatuses, magicPolishStyles } from "./enums";
import { asset, book, page } from "./book";
import { childProfile, family, parentUser } from "./family";

/**
 * One Magic Polish request (SS-83): a child or grown-up asked for polished
 * versions of a page's picture, and the ai-jobs queue runs it. IDs, a style,
 * a status and counts only: never the drawing, a prompt or the output.
 *
 * - `feature`: Magic Polish, or a page picture (SS-237), which the same job
 *   makes from the page's words instead of its drawing. `style` is Magic
 *   Polish's only.
 * - `source_asset_id`: the page's original drawing when it was asked for.
 *   The job works from it only while it is still the page's drawing. Null for
 *   a page picture on a page with no drawing.
 * - The requester (a parent or a child, exactly one) is whose AI level, quota
 *   and AI-use log row the job uses. Deleting them deletes the request.
 * - `versions_saved`: AI versions stored for it so far, so a retried job
 *   only makes the ones still missing.
 * - At most one open (`queued` or `running`) request per page and feature.
 * - `run_id` and `lease_until`: the one job run that may work on it. Another
 *   delivery can't claim it until the lease ends or the run releases it, and
 *   only that run can store versions or finish it.
 *
 * Retention (packages/policy retention.ts, `ai_versions`): deleted by the
 * nightly `ai-versions` rule once finished for `aiVersionUnchosenDays`, or a
 * day after it was asked for if it never finished; and with its page, book,
 * original, requester or family by foreign-key cascade.
 */
export const magicPolishRequest = sqliteTable(
  "magic_polish_request",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    bookId: text("book_id")
      .notNull()
      .references(() => book.id, { onDelete: "cascade" }),
    pageId: text("page_id")
      .notNull()
      .references(() => page.id, { onDelete: "cascade" }),
    feature: text("feature", { enum: aiVersionFeatures }).notNull().default("magic_polish"),
    sourceAssetId: text("source_asset_id").references(() => asset.id, { onDelete: "cascade" }),
    requestedByParentUserId: text("requested_by_parent_user_id").references(() => parentUser.id, { onDelete: "cascade" }),
    requestedByChildProfileId: text("requested_by_child_profile_id").references(() => childProfile.id, { onDelete: "cascade" }),
    style: text("style", { enum: magicPolishStyles }).notNull(),
    status: text("status", { enum: magicPolishRequestStatuses }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    versionsSaved: integer("versions_saved").notNull().default(0),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
    finishedAt: timestamp("finished_at"),
    /** The run that holds the request now (a random token from the claim), and until when. Null when no run holds it. */
    runId: text("run_id"),
    leaseUntil: timestamp("lease_until"),
  },
  (t) => [
    index("magic_polish_request_page_idx").on(t.pageId, t.createdAt),
    index("magic_polish_request_family_idx").on(t.familyId),
    index("magic_polish_request_updated_idx").on(t.updatedAt),
    uniqueIndex("magic_polish_request_one_open_unique").on(t.pageId, t.feature).where(sql`${t.status} in ('queued', 'running')`),
    check("magic_polish_request_feature_check", oneOf(t.feature, aiVersionFeatures)),
    check("magic_polish_request_source_check", sql`${t.feature} <> 'magic_polish' OR ${t.sourceAssetId} IS NOT NULL`),
    check("magic_polish_request_style_check", oneOf(t.style, magicPolishStyles)),
    check("magic_polish_request_status_check", oneOf(t.status, magicPolishRequestStatuses)),
    check(
      "magic_polish_request_one_requester_check",
      sql`(${t.requestedByParentUserId} IS NULL) <> (${t.requestedByChildProfileId} IS NULL)`,
    ),
    check("magic_polish_request_counts_check", sql`${t.attempts} >= 0 AND ${t.versionsSaved} >= 0`),
  ],
);
