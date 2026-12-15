import { daysToMs, retentionPeriods } from "@storybook-studio/policy";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { emailContact } from "../schema";
import type { EmailSender } from "./auth/email";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import type { Database } from "./db";
import { nightlyLimit } from "./retention/shared";

// Parents' contacts at the email provider (SS-180). Plunk keeps a contact for
// every recipient until we delete it, and the email records on it (recipient,
// subject, sender, time, delivery events) indefinitely; deleting the contact
// deletes those too (docs/email.md). So every address we email through Plunk
// gets an `email_contact` row first, and the nightly `email-contacts` rule
// deletes the contact at Plunk, then the row:
//
// - the night after the account is deleted (`delete_requested_at`, set in
//   the account deletion's own batch: `emailContactDeletionStatement`);
// - once no parent account has the address (an unfinished sign-up deleted,
//   any other path that removes a parent);
// - once no email has gone to it for `emailContactIdleDays` (24 months,
//   interim, pending attorney review). Plunk recreates the contact on the
//   next send, so an active family loses nothing.
//
// A family on legal hold keeps its parents' contacts (counted as held). The
// row holds the lowercased address only, and only until the contact is gone.

/**
 * A row is never due until its last send is this old, so a send still in
 * flight (the Plunk call times out after 10 seconds) has created its contact
 * before we look it up: otherwise the rule could find no contact, delete the
 * row, and the send then create a contact nothing tracks. A due row that was
 * just emailed waits for the next night.
 */
export const emailContactSettleMs = 60 * 60 * 1000;

/** Deletes the provider's contact for one address. Structurally `EmailContactDeleter` in packages/email. */
export interface EmailContactDeleter {
  deleteContact(address: string): Promise<"deleted" | "not_found">;
}

function normalize(address: string): string {
  return address.trim().toLowerCase();
}

/**
 * Record that `address` is about to be emailed through a provider that keeps
 * contacts. Internal: called by the senders in this package, inside an
 * operation already authorized (or, for the verification email, Better
 * Auth's own sign-up, which has no actor yet). Upserts: a new email to the
 * address moves `last_emailed_at` and cancels a pending deletion (the
 * address belongs to a parent again).
 */
export async function recordEmailContact(db: Database, address: string, provider: "plunk", now: number = Date.now()): Promise<void> {
  await db
    .insert(emailContact)
    .values({ email: normalize(address), provider, lastEmailedAt: new Date(now) })
    .onConflictDoUpdate({
      target: emailContact.email,
      set: { provider, lastEmailedAt: new Date(now), deleteRequestedAt: null, attempts: 0, lastAttemptAt: null, lastErrorCode: null },
    });
}

/**
 * The sender, recording each recipient in `email_contact` before the send
 * when its provider keeps contacts (Plunk). Recording first means a crash
 * between the two leaves at worst a row with no contact, which the rule
 * finds `not_found` and clears; never a contact with no row. Other senders
 * (the local outbox) pass through unchanged.
 */
export function trackedSender(db: Database, sender: EmailSender): EmailSender;
export function trackedSender(db: Database, sender: EmailSender | undefined): EmailSender | undefined;
export function trackedSender(db: Database, sender: EmailSender | undefined): EmailSender | undefined {
  if (sender === undefined || sender.provider === undefined) return sender;
  const provider = sender.provider;
  return {
    provider,
    async send(message) {
      await recordEmailContact(db, message.to, provider);
      await sender.send(message);
    },
  };
}

/**
 * The statement, for the account deletion's batch (SS-165), that asks for the
 * Plunk contacts of every parent of the family to be deleted. Runs before the
 * parent rows go, under the batch's guard (still pending, not on hold).
 */
export function emailContactDeletionStatement(db: Database, familyId: string, guard: SQL, now: number) {
  return db
    .update(emailContact)
    .set({ deleteRequestedAt: new Date(now) })
    .where(sql`${emailContact.email} IN (SELECT lower(email) FROM parent_user WHERE family_id = ${familyId}) AND ${emailContact.deleteRequestedAt} IS NULL AND ${guard}`);
}

export class EmailContactsNotConfiguredError extends Error {
  override name = "EmailContactsNotConfiguredError";
}

export interface EmailContactPurgeResult {
  /** Contacts deleted at the provider (or found already gone), and their rows. */
  readonly deleted: number;
  /** Due, but a parent with the address is in a family on legal hold: kept. */
  readonly held: number;
  /** Due, but the provider call failed: kept, retried on the next run. */
  readonly failed: number;
}

/** SQL: a parent account has this address. */
function ownedByParent(): SQL {
  return sql`EXISTS (SELECT 1 FROM parent_user p WHERE lower(p.email) = ${emailContact.email})`;
}

/** SQL: a parent with this address is in a family on legal hold. */
function onHold(): SQL {
  return sql`EXISTS (SELECT 1 FROM parent_user p JOIN family f ON f.id = p.family_id WHERE lower(p.email) = ${emailContact.email} AND f.legal_hold)`;
}

/**
 * Delete the provider contacts that are due (see the top of this file),
 * oldest first, at most `nightlyLimit` a night. The retention job only
 * (`retention.deleteEmailContacts`). A row emailed within the last hour
 * (`emailContactSettleMs`) waits, so no send is in flight. Each contact is deleted at the provider
 * first; only then is its row deleted, and only if no new email went to the
 * address meanwhile. A failed call leaves the row (attempts and the error
 * code recorded) and counts as `failed`: the rule then fails, so the sweep
 * retries and alerts. With rows due and no deleter (Plunk switched off after
 * use), throws `EmailContactsNotConfiguredError`, so it alerts rather than
 * keeping the addresses quietly.
 */
export async function deleteEmailContacts(ctx: AccessContext, deleter: EmailContactDeleter | undefined, now: number = Date.now()): Promise<EmailContactPurgeResult> {
  await authorize(ctx, "retention.deleteEmailContacts", { type: "database" }, { type: "email_contact", id: null });
  const idleBy = now - daysToMs(retentionPeriods.emailContactIdleDays);
  const settledBy = now - emailContactSettleMs;
  const due = sql`(${emailContact.deleteRequestedAt} IS NOT NULL OR ${emailContact.lastEmailedAt} <= ${idleBy} OR NOT ${ownedByParent()}) AND ${emailContact.lastEmailedAt} <= ${settledBy}`;
  const [heldRow] = await ctx.db.select({ n: sql<number>`count(*)` }).from(emailContact).where(sql`${due} AND ${onHold()}`);
  const rows = await ctx.db
    .select({ id: emailContact.id, email: emailContact.email, lastEmailedAt: emailContact.lastEmailedAt })
    .from(emailContact)
    .where(sql`${due} AND NOT ${onHold()}`)
    .orderBy(asc(sql`COALESCE(${emailContact.deleteRequestedAt}, ${emailContact.lastEmailedAt})`))
    .limit(nightlyLimit);
  const held = Number(heldRow?.n ?? 0);
  if (rows.length === 0) return { deleted: 0, held, failed: 0 };
  if (deleter === undefined) throw new EmailContactsNotConfiguredError(`${rows.length} email contact(s) due with no provider configured`);
  let deleted = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      await deleter.deleteContact(row.email);
    } catch (error) {
      failed++;
      const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code.slice(0, 64) : "UNKNOWN";
      await ctx.db
        .update(emailContact)
        .set({ attempts: sql`${emailContact.attempts} + 1`, lastAttemptAt: new Date(now), lastErrorCode: code })
        .where(eq(emailContact.id, row.id));
      continue;
    }
    // Kept if an email went to the address after we read the row: its new contact is tracked by the same row.
    await ctx.db.delete(emailContact).where(and(eq(emailContact.id, row.id), eq(emailContact.lastEmailedAt, row.lastEmailedAt)));
    deleted++;
  }
  return { deleted, held, failed };
}
