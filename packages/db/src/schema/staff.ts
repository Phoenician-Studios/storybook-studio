import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { id, oneOf, timestamp, timestamps } from "./columns";
import { staffAuthEventKinds, staffRoles, staffSecondFactorMethods } from "./enums";

// Staff sign-in (SS-171): Better Auth's tables for staff, kept apart from the
// parent ones (parent_user, auth_*). A second Better Auth instance with its
// own secret and cookie reads and writes only these, so a parent session can
// never resolve to a staff account or the other way round. No table here
// references a family, a parent or a child, and no family table references
// these. Only src/access/staffAuth reads or writes them. See docs/staff-auth.md.

/**
 * A staff member. Created only by the operator CLI (npm run staff-account),
 * never through the app: there is no staff sign-up. `handle` is the
 * pseudonymous ID that staff tools record (the legal-hold audit trail, the
 * admin actor's `staffId`); never reused once removed. `name` is required by
 * Better Auth's user model and always equals the handle. `image` is always
 * NULL. `two_factor_enabled` is set only by enrollment, together with the
 * password and the TOTP secret, so an account that can sign in always has a
 * second factor.
 */
export const staffUser = sqliteTable(
  "staff_user",
  {
    id: id(),
    handle: text("handle").notNull().unique(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    /** Better Auth's field. Always true: the operator vouches for the work address; nothing is emailed. */
    emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(true),
    image: text("image"),
    role: text("role", { enum: staffRoles }).notNull().default("admin"),
    twoFactorEnabled: integer("two_factor_enabled", { mode: "boolean" }).notNull().default(false),
    /** Set by the operator CLI (disable): sign-in is refused and every session is gone. Deleted 30 days later. */
    disabledAt: timestamp("disabled_at"),
    lastSignedInAt: timestamp("last_signed_in_at"),
    ...timestamps(),
  },
  (t) => [
    check("staff_user_role_check", oneOf(t.role, staffRoles)),
    check("staff_user_handle_check", sql`length(${t.handle}) BETWEEN 3 AND 32 AND ${t.handle} = lower(${t.handle})`),
    check("staff_user_name_check", sql`${t.name} = ${t.handle}`),
    check("staff_user_image_check", sql`${t.image} IS NULL`),
  ],
);

/**
 * A signed-in staff session (12 hours, never extended). `token` is the random
 * value in the staff session cookie. IP address and user agent are blanked
 * before insert (data minimization), as for parents.
 */
export const staffAuthSession = sqliteTable(
  "staff_auth_session",
  {
    id: id(),
    staffUserId: text("staff_user_id")
      .notNull()
      .references(() => staffUser.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: timestamp("expires_at").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    ...timestamps(),
  },
  (t) => [index("staff_auth_session_user_idx").on(t.staffUserId), index("staff_auth_session_expires_idx").on(t.expiresAt)],
);

/**
 * The staff member's password (`provider_id` "credential"): `password` holds
 * Better Auth's scrypt hash, never the password. Written only by enrollment.
 * The OAuth columns are part of Better Auth's model and stay empty.
 */
export const staffAuthAccount = sqliteTable(
  "staff_auth_account",
  {
    id: id(),
    staffUserId: text("staff_user_id")
      .notNull()
      .references(() => staffUser.id, { onDelete: "cascade" }),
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
  (t) => [index("staff_auth_account_user_idx").on(t.staffUserId)],
);

/**
 * Better Auth's one-time values for staff: the pending second-factor
 * challenge of a sign-in (10 minutes) and its attempt counter. Deleted when
 * used, and nightly once expired.
 */
export const staffAuthVerification = sqliteTable(
  "staff_auth_verification",
  {
    id: id(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    ...timestamps(),
  },
  (t) => [index("staff_auth_verification_identifier_idx").on(t.identifier), index("staff_auth_verification_expires_idx").on(t.expiresAt)],
);

/**
 * The staff member's second factor (Better Auth's two-factor plugin model).
 * `secret` is the TOTP secret, encrypted with STAFF_AUTH_SECRET. `backup_codes`
 * is a JSON list of the unused recovery codes' keyed hashes (HMAC-SHA-256),
 * never the codes. `failed_verification_count` and `locked_until` are the
 * plugin's own lockout.
 */
export const staffTwoFactor = sqliteTable(
  "staff_two_factor",
  {
    id: id(),
    staffUserId: text("staff_user_id")
      .notNull()
      .unique()
      .references(() => staffUser.id, { onDelete: "cascade" }),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    verified: integer("verified", { mode: "boolean" }).notNull().default(true),
    failedVerificationCount: integer("failed_verification_count").notNull().default(0),
    lockedUntil: timestamp("locked_until"),
  },
  (t) => [index("staff_two_factor_secret_idx").on(t.secret)],
);

/**
 * A one-time enrollment link from the operator CLI (24 hours). Holds the
 * SHA-256 of the link's token, never the token, and, once the staff member
 * opens the link, the TOTP secret they are setting up (encrypted). Deleted
 * when enrollment finishes, when a new link is issued, and nightly once
 * expired.
 */
export const staffEnrollment = sqliteTable(
  "staff_enrollment",
  {
    id: id(),
    staffUserId: text("staff_user_id")
      .notNull()
      .unique()
      .references(() => staffUser.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    pendingSecret: text("pending_secret"),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at")
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (t) => [index("staff_enrollment_expires_idx").on(t.expiresAt)],
);

/**
 * The staff sign-in audit trail (SS-171): sign-in, sign-out, each failed
 * step, lockouts and account changes. Append-only. Kind, handle and time:
 * no IP address, user agent, typed email, password or code. A failed
 * password for an email that matches no account has a null handle (the typed
 * email isn't kept: it could be a password typed in the wrong box).
 * `staff_user_id` is kept as plain text, not a foreign key, so the trail
 * outlives a removed account until the nightly sweep deletes it after a year.
 * Also the per-account limiter: failed attempts are counted from here.
 */
export const staffAuthEvent = sqliteTable(
  "staff_auth_event",
  {
    id: id(),
    staffUserId: text("staff_user_id"),
    staffHandle: text("staff_handle"),
    kind: text("kind", { enum: staffAuthEventKinds }).notNull(),
    method: text("method", { enum: staffSecondFactorMethods }),
    /** For account changes: the operator's handle as given to the CLI, or `self` for enrollment. */
    byHandle: text("by_handle"),
    occurredAt: timestamp("occurred_at").notNull(),
  },
  (t) => [
    index("staff_auth_event_user_idx").on(t.staffUserId, t.kind, t.occurredAt),
    index("staff_auth_event_occurred_idx").on(t.occurredAt),
    check("staff_auth_event_kind_check", oneOf(t.kind, staffAuthEventKinds)),
    check("staff_auth_event_method_check", oneOf(t.method, staffSecondFactorMethods)),
  ],
);
