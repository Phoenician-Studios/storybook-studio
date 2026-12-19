import { sql } from "drizzle-orm";
import { check, index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { id, oneOf, timestamp } from "./columns";
import { staffViewEndReasons } from "./enums";

// The god view (SS-190): a staff member viewing the app as a family's parent,
// or as one of its children, view-only. The trail of who viewed whom, when,
// why and which pages. Staff data like the staff sign-in trail (SS-171): only
// src/access/staffView.ts reads or writes it, and no parent, child or family
// table references it. It names the family, parent and child by plain ID
// columns, not foreign keys, so the record of a view outlives a deleted
// account until the nightly sweep deletes it a year after the view ended. It
// is never shown to the family (the parent isn't told: user decision,
// 2026-12-19). See docs/staff-view.md.

/**
 * One view. `token_hash` is the SHA-256 of the random value in the view
 * cookie, never the value; it is cleared when the view ends, so an ended
 * view can't be used again. `staff_session_id` is the staff sign-in session
 * that started it: the view works only while that session is live.
 * `reason` is the staff member's own words, required to start (no child
 * details: the form says so).
 */
export const staffViewSession = sqliteTable(
  "staff_view_session",
  {
    id: id(),
    staffUserId: text("staff_user_id").notNull(),
    staffHandle: text("staff_handle").notNull(),
    staffSessionId: text("staff_session_id").notNull(),
    familyId: text("family_id").notNull(),
    parentUserId: text("parent_user_id").notNull(),
    /** Null while viewing as the parent; the child whose kid screens are viewed otherwise. */
    childProfileId: text("child_profile_id"),
    reason: text("reason").notNull(),
    tokenHash: text("token_hash").unique(),
    startedAt: timestamp("started_at").notNull(),
    endedAt: timestamp("ended_at"),
    endReason: text("end_reason", { enum: staffViewEndReasons }),
  },
  (t) => [
    index("staff_view_session_staff_session_idx").on(t.staffSessionId),
    index("staff_view_session_ended_idx").on(t.endedAt),
    check("staff_view_session_end_reason_check", oneOf(t.endReason, staffViewEndReasons)),
    check("staff_view_session_reason_check", sql`length(${t.reason}) BETWEEN 10 AND 500`),
    // An open view has a token; an ended one has an end time and reason and no token.
    check(
      "staff_view_session_state_check",
      sql`(${t.endedAt} IS NULL AND ${t.endReason} IS NULL AND ${t.tokenHash} IS NOT NULL) OR (${t.endedAt} IS NOT NULL AND ${t.endReason} IS NOT NULL AND ${t.tokenHash} IS NULL)`,
    ),
  ],
);

/** A page opened during a view: the path only (no query string, no content) and the time. */
export const staffViewPage = sqliteTable(
  "staff_view_page",
  {
    id: id(),
    viewId: text("view_id")
      .notNull()
      .references(() => staffViewSession.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    viewedAt: timestamp("viewed_at").notNull(),
  },
  (t) => [index("staff_view_page_view_idx").on(t.viewId), check("staff_view_page_path_check", sql`length(${t.path}) BETWEEN 1 AND 300 AND substr(${t.path}, 1, 1) = '/'`)],
);
