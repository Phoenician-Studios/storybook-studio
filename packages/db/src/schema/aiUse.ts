import { check, index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { id, oneOf, timestamp } from "./columns";
import { aiUseActorTypes, aiUseFeatures } from "./enums";
import { childProfile, family } from "./family";
import { book, page } from "./book";

/**
 * The per-book AI-use log (SS-82, CLAUDE.md "Log AI use per book"): one row
 * per AI call whose output was released. Which helper, which page, which
 * provider and model, when, and whether a parent or a child made the call
 * (and which child). Never the child's input,
 * a prompt or the output. Only src/access/aiUse.ts writes it, and only the
 * privacy dashboard and export (src/access/childData.ts) read it.
 *
 * Retention (packages/policy retention.ts, `ai_use_log`): kept as long as the
 * book and deleted with it. The cascades also delete a row with its page (so
 * a child's deletion, which deletes their pages, takes the log of those pages
 * with it), with the child who made the call, and with the family.
 */
export const aiUseLog = sqliteTable(
  "ai_use_log",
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
    actorType: text("actor_type", { enum: aiUseActorTypes }).notNull(),
    /** The child who made the call in kid mode; null when a parent made it. */
    childProfileId: text("child_profile_id").references(() => childProfile.id, { onDelete: "cascade" }),
    feature: text("feature", { enum: aiUseFeatures }).notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    occurredAt: timestamp("occurred_at").notNull(),
  },
  (t) => [
    index("ai_use_log_book_idx").on(t.bookId, t.occurredAt),
    index("ai_use_log_page_idx").on(t.pageId),
    index("ai_use_log_child_idx").on(t.childProfileId),
    check("ai_use_log_feature_check", oneOf(t.feature, aiUseFeatures)),
    check("ai_use_log_actor_type_check", oneOf(t.actorType, aiUseActorTypes)),
    check(
      "ai_use_log_actor_check",
      sql`(${t.actorType} = 'child' AND ${t.childProfileId} IS NOT NULL) OR (${t.actorType} = 'parent' AND ${t.childProfileId} IS NULL)`,
    ),
  ],
);
