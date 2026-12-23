import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { id, timestamp, timestamps } from "./columns";
import { parentUser } from "./family";

// Better Auth's tables for parent sign-in (SS-60). Better Auth's `user` model
// maps onto `parent_user` (./family.ts); these hold its sessions, its
// credentials and its one-time verification tokens. Parents only: a child
// never has a row here (children sign in by PIN or picture password under a
// parent's session). Every row is deleted with its parent, and so with the
// family (ON DELETE CASCADE). Only src/access/auth reads or writes them.

/**
 * A signed-in parent session. `token` is the random value in the HTTP-only
 * session cookie. IP address and user agent are deliberately not stored
 * (data minimization): the auth module blanks them before insert.
 */
export const authSession = sqliteTable(
  "auth_session",
  {
    id: id(),
    parentUserId: text("parent_user_id")
      .notNull()
      .references(() => parentUser.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: timestamp("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    ...timestamps(),
  },
  (t) => [index("auth_session_parent_user_idx").on(t.parentUserId), index("auth_session_expires_idx").on(t.expiresAt)],
);

/**
 * A way to sign in. `provider_id` "credential" is email and password:
 * `password` holds the password hash, never the password. "google" (SS-213)
 * holds Google's account ID in `account_id` and nothing else: the OAuth token
 * columns are part of Better Auth's model and stay empty.
 */
export const authAccount = sqliteTable(
  "auth_account",
  {
    id: id(),
    parentUserId: text("parent_user_id")
      .notNull()
      .references(() => parentUser.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    ...timestamps(),
  },
  (t) => [index("auth_account_parent_user_idx").on(t.parentUserId)],
);

/**
 * One-time values Better Auth checks later, such as an email-verification
 * token. Short-lived (`expires_at`). Better Auth deletes a row when it is
 * used; sweeping expired, unused rows is a retention-job follow-up.
 */
export const authVerification = sqliteTable(
  "auth_verification",
  {
    id: id(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    ...timestamps(),
  },
  (t) => [index("auth_verification_identifier_idx").on(t.identifier)],
);
