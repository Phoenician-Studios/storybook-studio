import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { authSession } from "./auth";
import { id, timestamp, timestamps } from "./columns";
import { childProfile, family } from "./family";

// Kid mode (SS-64): children sign in by PIN or picture password under a
// parent's session, never with an email or password of their own. These
// tables hold IDs and times only, no child content. Only
// src/access/kidMode.ts reads or writes them.

/**
 * Kid mode on one parent session (one device). While a row exists, the parent
 * session is locked: it resolves to no parent actor, so parent settings,
 * checkout and sharing are closed on that device until the grown-up signs in
 * again. Signing out deletes the auth_session row, and this row with it.
 *
 * `child_profile_id` is the child signed in right now, or NULL while the
 * device shows the "who's making a book" picker. A deleted profile sets it
 * back to NULL, so the device stays locked and returns to the picker.
 */
export const childSession = sqliteTable(
  "child_session",
  {
    id: id(),
    authSessionId: text("auth_session_id")
      .notNull()
      .unique()
      .references(() => authSession.id, { onDelete: "cascade" }),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    childProfileId: text("child_profile_id").references(() => childProfile.id, { onDelete: "set null" }),
    /** When the current child signed in. NULL while no child is signed in. */
    childSignedInAt: timestamp("child_signed_in_at"),
    ...timestamps(),
  },
  (t) => [index("child_session_family_idx").on(t.familyId)],
);

/**
 * One child sign-in attempt, recorded before the PIN is checked, for the rate
 * limit. Deleted when the child signs in, pruned once older than the
 * rate-limit window, and deleted with the profile.
 */
export const childSignInAttempt = sqliteTable(
  "child_sign_in_attempt",
  {
    id: id(),
    childProfileId: text("child_profile_id")
      .notNull()
      .references(() => childProfile.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at")
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [index("child_sign_in_attempt_child_idx").on(t.childProfileId, t.createdAt)],
);
