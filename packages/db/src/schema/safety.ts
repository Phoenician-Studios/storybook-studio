import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { asset, book, page } from "./book";
import { id, oneOf, timestamp } from "./columns";
import {
  actorTypes,
  aiHelperFeatures,
  consentActions,
  consentMethods,
  consentPurposes,
  moderationCategories,
  moderationFields,
  moderationSources,
  moderationStatuses,
  reviewDecisions,
} from "./enums";
import { childProfile, family, parentUser } from "./family";

/**
 * Something moderation flagged. It points at the flagged book, page or asset
 * and never copies the content itself. A flag on AI output (source
 * `ai_output`, SS-159) names the page and the AI feature; the output itself
 * was dropped and is not kept anywhere. A flag on the book's own story text
 * (source `text_filter`, SS-106) names the field and, for page text and
 * suggestions, the page; the text stays where it is and is never copied.
 */
export const moderationFlag = sqliteTable(
  "moderation_flag",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    bookId: text("book_id").references(() => book.id, { onDelete: "cascade" }),
    pageId: text("page_id").references(() => page.id, { onDelete: "cascade" }),
    assetId: text("asset_id").references(() => asset.id, { onDelete: "cascade" }),
    source: text("source", { enum: moderationSources }).notNull(),
    category: text("category", { enum: moderationCategories }).notNull(),
    /** The AI feature whose output was flagged (source `ai_output`), else null. */
    aiFeature: text("ai_feature", { enum: aiHelperFeatures }),
    /** The story-text field a text-filter flag is about (source `text_filter`, SS-106), else null. */
    field: text("field", { enum: moderationFields }),
    status: text("status", { enum: moderationStatuses }).notNull().default("open"),
    resolvedBy: text("resolved_by"),
    createdAt: timestamp("created_at")
      .notNull()
      .$defaultFn(() => new Date()),
    resolvedAt: timestamp("resolved_at"),
    /** The reviewer's latest decision (SS-110), else null. See `reviewDecisions`. */
    decision: text("decision", { enum: reviewDecisions }),
    /** The staff member who escalated the flag (SS-110); a different reviewer must close it. */
    escalatedBy: text("escalated_by"),
    escalatedAt: timestamp("escalated_at"),
    /** When the reviewer's latest decision was made (SS-110). */
    decidedAt: timestamp("decided_at"),
    /**
     * The parent who kept a personal-information flag for a private print
     * (SS-173), else null. The flag stays open: it still holds share links,
     * the gallery and any public copy, and stays in the staff queue.
     */
    keptForPrintBy: text("kept_for_print_by"),
    keptForPrintAt: timestamp("kept_for_print_at"),
    /**
     * The field revision (its text timestamp, ms; 0 if never changed) the
     * parent kept. The keep counts only while the field is still at it: new
     * or edited words raise the flag again.
     */
    keptForPrintRevision: integer("kept_for_print_revision"),
  },
  (t) => [
    index("moderation_flag_status_idx").on(t.status, t.createdAt),
    index("moderation_flag_family_idx").on(t.familyId),
    check("moderation_flag_source_check", oneOf(t.source, moderationSources)),
    check("moderation_flag_category_check", oneOf(t.category, moderationCategories)),
    check("moderation_flag_status_check", oneOf(t.status, moderationStatuses)),
    check("moderation_flag_ai_feature_check", oneOf(t.aiFeature, aiHelperFeatures)),
    check("moderation_flag_field_check", oneOf(t.field, moderationFields)),
    check("moderation_flag_decision_check", oneOf(t.decision, reviewDecisions)),
  ],
);

/**
 * Consent, append-only: each grant or revocation is a new row, and the
 * current state for a (family, child, purpose) is its latest row. One row
 * covers one purpose, so separate disclosures are never bundled.
 * `child_profile_id` is null when the consent covers the whole family.
 * `notice_version` records which notice the parent saw, and `method` how
 * the parent was verified: a VPC grant always has one (CHECK below).
 * The consent's scope is its `purpose` plus `child_profile_id`.
 */
export const consentRecord = sqliteTable(
  "consent_record",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    parentUserId: text("parent_user_id").references(() => parentUser.id, { onDelete: "set null" }),
    childProfileId: text("child_profile_id").references(() => childProfile.id, {
      onDelete: "cascade",
    }),
    purpose: text("purpose", { enum: consentPurposes }).notNull(),
    action: text("action", { enum: consentActions }).notNull(),
    method: text("method", { enum: consentMethods }),
    noticeVersion: text("notice_version").notNull(),
    recordedAt: timestamp("recorded_at")
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [
    index("consent_record_lookup_idx").on(t.familyId, t.childProfileId, t.purpose, t.recordedAt),
    check("consent_record_purpose_check", oneOf(t.purpose, consentPurposes)),
    check("consent_record_action_check", oneOf(t.action, consentActions)),
    check("consent_record_method_check", oneOf(t.method, consentMethods)),
    check(
      "consent_record_vpc_method_check",
      sql`${t.purpose} <> 'vpc' OR ${t.action} <> 'granted' OR ${t.method} IS NOT NULL`,
    ),
  ],
);

/**
 * Who did what, when. IDs only: `metadata` must never hold child content,
 * PINs, tokens or personal information. Rows outlive a deleted family with
 * `family_id` set to null; how long they are kept is set by SS-115.
 */
export const auditLog = sqliteTable(
  "audit_log",
  {
    id: id(),
    occurredAt: timestamp("occurred_at")
      .notNull()
      .$defaultFn(() => new Date()),
    familyId: text("family_id").references(() => family.id, { onDelete: "set null" }),
    actorType: text("actor_type", { enum: actorTypes }).notNull(),
    actorId: text("actor_id"),
    action: text("action").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id"),
    metadata: text("metadata", { mode: "json" }).$type<Record<string, string | number | boolean | null>>(),
  },
  (t) => [
    index("audit_log_family_idx").on(t.familyId, t.occurredAt),
    index("audit_log_occurred_idx").on(t.occurredAt),
    check("audit_log_actor_type_check", oneOf(t.actorType, actorTypes)),
  ],
);
