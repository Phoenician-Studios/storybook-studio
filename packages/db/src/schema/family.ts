import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { id, oneOf, timestamps } from "./columns";
import { ageBands, parentRoles } from "./enums";

/**
 * The family account. Everything a family owns hangs off this row and is
 * deleted with it (ON DELETE CASCADE). Deliberately holds no personal
 * information: no family or surname, no location.
 */
export const family = sqliteTable("family", {
  id: id(),
  ...timestamps(),
});

/**
 * A parent or guardian: the adult account holder. Shaped so Better Auth's
 * `user` model can map onto it (SS-60 adds sessions and accounts).
 * The grown-up PIN unlocks the parent approval gate; only its hash is stored.
 */
export const parentUser = sqliteTable(
  "parent_user",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    role: text("role", { enum: parentRoles }).notNull().default("owner"),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
    /**
     * Required by Better Auth's user model. Always NULL: the auth module
     * blanks it on every write and the endpoint that sets it is off (SS-60).
     * Author photos, if ever added, get their own consented flow.
     */
    image: text("image"),
    grownUpPinHash: text("grown_up_pin_hash"),
    ...timestamps(),
  },
  (t) => [index("parent_user_family_idx").on(t.familyId), check("parent_user_role_check", oneOf(t.role, parentRoles))],
);

/**
 * A child creator. Data minimization (CLAUDE.md, product plan §6): a child
 * profile holds ONLY a nickname, an age band, an avatar and a PIN hash, plus
 * the keys and timestamps every row has. No email, password, surname,
 * birthday, school, photo or location. A test fails if a column is added.
 *
 * - `avatar` is the key of a preset avatar, never a photo or an upload.
 * - `pin_hash` is the hash of the child's PIN or picture-password sequence.
 */
export const childProfile = sqliteTable(
  "child_profile",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    nickname: text("nickname").notNull(),
    ageBand: text("age_band", { enum: ageBands }).notNull(),
    avatar: text("avatar").notNull(),
    pinHash: text("pin_hash").notNull(),
    ...timestamps(),
  },
  (t) => [
    index("child_profile_family_idx").on(t.familyId),
    check("child_profile_age_band_check", oneOf(t.ageBand, ageBands)),
    check("child_profile_nickname_length_check", sql`length(${t.nickname}) between 1 and 30`),
  ],
);

/**
 * A shipping address. Addresses belong to the family and the parent who added
 * it, never to a child: there is no child_profile reference here on purpose.
 */
export const address = sqliteTable(
  "address",
  {
    id: id(),
    familyId: text("family_id")
      .notNull()
      .references(() => family.id, { onDelete: "cascade" }),
    createdByParentUserId: text("created_by_parent_user_id").references(() => parentUser.id, {
      onDelete: "set null",
    }),
    recipientName: text("recipient_name").notNull(),
    line1: text("line1").notNull(),
    line2: text("line2"),
    city: text("city").notNull(),
    region: text("region").notNull(),
    postalCode: text("postal_code").notNull(),
    country: text("country").notNull().default("US"),
    ...timestamps(),
  },
  (t) => [
    index("address_family_idx").on(t.familyId),
    check("address_country_check", sql`length(${t.country}) = 2`),
  ],
);
