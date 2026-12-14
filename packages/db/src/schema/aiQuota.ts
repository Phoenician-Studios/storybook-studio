import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { id, oneOf, timestamp } from "./columns";
import { aiQuotaScopes } from "./enums";
import { childProfile, family } from "./family";

/**
 * AI rate-limit windows (SS-34): how many units of AI help a family, or one
 * child, used in a one-minute window. IDs, times and counts only, never
 * content. Only src/access/aiQuota.ts reads or writes it. The nightly
 * retention job deletes every window that has ended (packages/policy
 * retention.ts, `ai_rate_limits`); deleting the family or the child deletes
 * their rows at once.
 *
 * `subject_id` is the family ID for a `family` row and the child profile ID
 * for a `child` row; the unique index makes the upsert in aiQuota.ts atomic.
 */
export const aiQuotaWindow = sqliteTable(
  "ai_quota_window",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    childProfileId: text("child_profile_id").references(() => childProfile.id, { onDelete: "cascade" }),
    scope: text("scope", { enum: aiQuotaScopes }).notNull(),
    subjectId: text("subject_id").notNull(),
    windowStart: timestamp("window_start").notNull(),
    units: integer("units").notNull(),
  },
  (t) => [
    uniqueIndex("ai_quota_window_subject_idx").on(t.scope, t.subjectId, t.windowStart),
    index("ai_quota_window_start_idx").on(t.windowStart),
    check("ai_quota_window_scope_check", oneOf(t.scope, aiQuotaScopes)),
    check("ai_quota_window_units_check", sql`${t.units} >= 0`),
    check(
      "ai_quota_window_subject_check",
      sql`(${t.scope} = 'family' AND ${t.subjectId} = ${t.familyId} AND ${t.childProfileId} IS NULL) OR (${t.scope} = 'child' AND ${t.subjectId} = ${t.childProfileId})`,
    ),
  ],
);
