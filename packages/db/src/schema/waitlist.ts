import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { id, timestamp } from "./columns";

/**
 * The parent-only waitlist on the landing page (SS-45). One row per email
 * address a grown-up entered. It holds the address (lowercased), when they
 * ticked "I'm 18 or older, and I'm a parent or legal guardian", and the
 * double opt-in state: the address is on the list only once `confirmed_at`
 * is set, by the link in the confirmation email.
 *
 * Nothing about a child, no name, no IP address and no user agent: a test
 * fails if a column is added. Tokens are stored as SHA-256 hashes only. No
 * foreign key: the waitlist has nothing to do with a family or an account.
 *
 * Kept per `waitlistPeriods` (packages/policy): an unconfirmed row 7 days, a
 * confirmed one until its owner leaves and at most 24 months; the nightly
 * `waitlist` rule deletes the rest. Written only by `src/access/waitlist.ts`.
 */
export const waitlistEntry = sqliteTable(
  "waitlist_entry",
  {
    id: id(),
    email: text("email").notNull(),
    /** When the adult attestation was ticked (the latest sign-up for this address). */
    adultAttestedAt: timestamp("adult_attested_at").notNull(),
    createdAt: timestamp("created_at").notNull(),
    /** Set by the confirmation link. Null: not on the list yet. */
    confirmedAt: timestamp("confirmed_at"),
    /** SHA-256 (hex) of the newest confirmation link's secret. Works once, until `confirm_expires_at`. */
    confirmTokenHash: text("confirm_token_hash"),
    confirmExpiresAt: timestamp("confirm_expires_at"),
    /** SHA-256 (hex) of the newest "leave the waitlist" link's secret. */
    leaveTokenHash: text("leave_token_hash"),
    /** Emails sent to this address in the window that started at `email_window_started_at` (the resend limit). */
    emailsSent: integer("emails_sent").notNull().default(0),
    emailWindowStartedAt: timestamp("email_window_started_at").notNull(),
  },
  (t) => [
    uniqueIndex("waitlist_entry_email_idx").on(t.email),
    index("waitlist_entry_created_idx").on(t.createdAt),
    index("waitlist_entry_confirmed_idx").on(t.confirmedAt),
    check("waitlist_entry_email_lower_check", sql`${t.email} = lower(${t.email})`),
  ],
);
