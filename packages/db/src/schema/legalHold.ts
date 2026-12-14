import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { id, oneOf, timestamp } from "./columns";
import { legalHoldActorTypes, legalHoldClearReasons, legalHoldEventKinds, legalHoldReasonCodes } from "./enums";
import { family } from "./family";

/**
 * A legal hold on a family (SS-167): while one is active (not cleared), the
 * family's `legal_hold` flag is set and nothing of theirs is deleted (SS-66).
 * Staff set and clear holds; the retention sweep ends expired ones. A family
 * can have several, one active per reason code; the flag is set while any is
 * active. A reason code and dates only: no free text, nothing about the child
 * or the report. Readable by staff only (`legalHold.read`).
 *
 * `family_id` is set to null if the family row is ever deleted, so the
 * record that a hold existed outlives it until the retention sweep deletes it
 * 3 years after the hold ended (`legalHoldRecordDays`).
 */
export const legalHold = sqliteTable(
  "legal_hold",
  {
    id: id(),
    familyId: text("family_id").references(() => family.id, { onDelete: "set null" }),
    reasonCode: text("reason_code", { enum: legalHoldReasonCodes }).notNull(),
    /** The staff ID that set it. */
    setBy: text("set_by").notNull(),
    setAt: timestamp("set_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    clearedAt: timestamp("cleared_at"),
    /** The staff ID that cleared it, or `job:retention` when it expired. */
    clearedBy: text("cleared_by"),
    clearReason: text("clear_reason", { enum: legalHoldClearReasons }),
  },
  (t) => [
    // One active hold per family and reason code: setting it again extends it.
    uniqueIndex("legal_hold_active_idx").on(t.familyId, t.reasonCode).where(sql`${t.clearedAt} IS NULL`),
    index("legal_hold_expiry_idx").on(t.clearedAt, t.expiresAt),
    index("legal_hold_family_idx").on(t.familyId),
    check("legal_hold_reason_code_check", oneOf(t.reasonCode, legalHoldReasonCodes)),
    check("legal_hold_clear_reason_check", oneOf(t.clearReason, legalHoldClearReasons)),
    check("legal_hold_expiry_check", sql`${t.expiresAt} > ${t.setAt}`),
    check(
      "legal_hold_cleared_check",
      sql`(${t.clearedAt} IS NULL AND ${t.clearedBy} IS NULL AND ${t.clearReason} IS NULL) OR (${t.clearedAt} IS NOT NULL AND ${t.clearedBy} IS NOT NULL AND ${t.clearReason} IS NOT NULL)`,
    ),
  ],
);

/**
 * The audit trail of legal holds (SS-167): one row for every change, with
 * who made it, the reason code, the expiry and the state before. Append-only.
 * IDs, codes, dates and flags only: never free text or child content. Kept
 * apart from `audit_log`, which a family's parents may read
 * (`auditLog.read`): a parent must never learn of a hold. Deleted with its
 * hold record (cascade), 3 years after the hold ended.
 */
export const legalHoldEvent = sqliteTable(
  "legal_hold_event",
  {
    id: id(),
    legalHoldId: text("legal_hold_id")
      .notNull()
      .references(() => legalHold.id, { onDelete: "cascade" }),
    familyId: text("family_id").references(() => family.id, { onDelete: "set null" }),
    occurredAt: timestamp("occurred_at").notNull(),
    kind: text("kind", { enum: legalHoldEventKinds }).notNull(),
    actorType: text("actor_type", { enum: legalHoldActorTypes }).notNull(),
    /** The staff ID, or `job:retention`. */
    actorId: text("actor_id").notNull(),
    reasonCode: text("reason_code", { enum: legalHoldReasonCodes }).notNull(),
    /** The hold's expiry after this change (for `cleared` and `expired`, the expiry it had). */
    expiresAt: timestamp("expires_at").notNull(),
    /** The previous state: the hold's expiry before an extension, else null. */
    previousExpiresAt: timestamp("previous_expires_at"),
    /** The previous state: whether the family was on hold (any code) before this change. */
    familyHeldBefore: integer("family_held_before", { mode: "boolean" }).notNull(),
    /** Whether the family is still on hold (any code) after this change. */
    familyHeldAfter: integer("family_held_after", { mode: "boolean" }).notNull(),
    /** For `cleared` and `expired`: why the hold ended. */
    clearReason: text("clear_reason", { enum: legalHoldClearReasons }),
  },
  (t) => [
    index("legal_hold_event_hold_idx").on(t.legalHoldId, t.occurredAt),
    index("legal_hold_event_family_idx").on(t.familyId, t.occurredAt),
    check("legal_hold_event_kind_check", oneOf(t.kind, legalHoldEventKinds)),
    check("legal_hold_event_actor_type_check", oneOf(t.actorType, legalHoldActorTypes)),
    check("legal_hold_event_reason_code_check", oneOf(t.reasonCode, legalHoldReasonCodes)),
    check("legal_hold_event_clear_reason_check", oneOf(t.clearReason, legalHoldClearReasons)),
  ],
);
