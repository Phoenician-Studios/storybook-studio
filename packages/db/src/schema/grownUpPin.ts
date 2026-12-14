import { check, index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { authSession } from "./auth";
import { id, oneOf, timestamp, timestamps } from "./columns";
import { grownUpAttemptKinds } from "./enums";
import { family, parentUser } from "./family";

// The grown-up PIN (SS-65): the parent approval gate. The PIN's hash lives in
// parent_user.grown_up_pin_hash. These tables hold IDs and times only. Only
// src/access/grownUpPin.ts reads or writes them.

/**
 * The approval gate opened on one parent session (one device) by entering
 * the grown-up PIN. While a row exists and `expires_at` is in the future,
 * the session's parent actor has `grownUpPinVerified`. Deleted when the
 * session ends, when kid mode starts on it, when the parent locks it, and
 * when the PIN is changed on another session.
 */
export const grownUpUnlock = sqliteTable(
  "grown_up_unlock",
  {
    id: id(),
    authSessionId: text("auth_session_id")
      .notNull()
      .unique()
      .references(() => authSession.id, { onDelete: "cascade" }),
    parentUserId: text("parent_user_id")
      .notNull()
      .references(() => parentUser.id, { onDelete: "cascade" }),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at").notNull(),
    ...timestamps(),
  },
  (t) => [index("grown_up_unlock_parent_idx").on(t.parentUserId)],
);

/**
 * One grown-up PIN or password attempt, recorded before it is checked, for
 * the rate limit and lockout. No PIN, password, IP address or device data.
 * Deleted on a right answer, pruned once older than the window, and deleted
 * with the parent.
 */
export const grownUpAttempt = sqliteTable(
  "grown_up_attempt",
  {
    id: id(),
    parentUserId: text("parent_user_id")
      .notNull()
      .references(() => parentUser.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: grownUpAttemptKinds }).notNull(),
    createdAt: timestamp("created_at")
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [
    index("grown_up_attempt_parent_idx").on(t.parentUserId, t.kind, t.createdAt),
    check("grown_up_attempt_kind_check", oneOf(t.kind, grownUpAttemptKinds)),
  ],
);
