import { daysToMs, waitlistPeriods } from "@storybook-studio/policy";
import { and, eq, gt, isNotNull, isNull, lte, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { waitlistEntry } from "../../schema";
import type { EmailSender } from "../auth/email";
import { authorize } from "../authorize";
import type { AccessContext } from "../context";
import type { Database } from "../db";
import { trackedSender } from "../emailContacts";
import { InvalidInputError } from "../errors";
import { waitlistAlreadyJoinedEmail, waitlistConfirmationEmail } from "./email";
import { formatToken, hashesMatch, hashSecret, newSecret, parseToken } from "./tokens";

// The parent-only waitlist on the landing page (SS-45), with double opt-in:
// an address is on the list only after its owner opens the link we email.
//
// Joining, confirming and leaving are done by a visitor with no account, so
// there is no actor to ask the policy about. Like parent sign-up (./auth) and
// staff enrollment (./staffAuth), they are a session-less exception to
// "authorize first": confined to this folder, they touch only
// `waitlist_entry` (and, through `trackedSender`, the email's
// `email_contact` row), and what lets a caller change a row is the secret
// from the email, compared in constant time against the stored hash.
//
// Nothing here returns the list. No function reads more than the one row a
// link's token names, and no policy action reads the waitlist: not for a
// parent, not for staff. The nightly rule (`purgeWaitlist`) goes through
// `can()` as the retention job and returns counts only.
//
// Never log an address or a token.

const hourMs = 3_600_000;

/** A grown-up's email address: trimmed, lowercased, at most 254 characters. */
export const waitlistEmail = z
  .string()
  .trim()
  .max(254)
  .pipe(z.email())
  .transform((s) => s.toLowerCase());

/** Where the links in the waitlist emails point (the web app's routes). */
export const waitlistConfirmPath = "/waitlist/confirm";
export const waitlistLeavePath = "/waitlist/leave";

/**
 * Thrown when too many new addresses arrived in the last hour
 * (`waitlistPeriods.maxNewAddressesPerHour`). The form says to try again
 * later. Nothing was stored or sent.
 */
export class WaitlistBusyError extends Error {
  override readonly name = "WaitlistBusyError";
  constructor() {
    super("The waitlist is taking too many new addresses right now");
  }
}

export interface JoinWaitlistInput {
  /** As typed. Validated here. */
  readonly email: string;
  /** The "I'm 18 or older, and I'm a parent or legal guardian" box. Must be true. */
  readonly adultAttested: boolean;
  /** The app's origin, from the validated config (never from the request). */
  readonly baseURL: string;
}

/**
 * What happened, for tests and counts. The boundary must answer the visitor
 * the same way for all three, so the form never shows whether an address was
 * already on the list.
 */
export type JoinWaitlistOutcome = "confirmation_sent" | "already_joined_sent" | "email_limit_reached";

function link(baseURL: string, path: string, token: string): string {
  const url = new URL(path, baseURL);
  url.searchParams.set("token", token);
  return url.toString();
}

/**
 * A visitor submits the form. Stores the address as unconfirmed (or refreshes
 * the unconfirmed row it already has) and emails the confirmation link; for
 * an address already confirmed, emails a note with a fresh link to leave
 * instead. At most `maxConfirmationEmails` emails per address per window:
 * past that nothing is sent and nothing changes.
 *
 * The caller has already checked Turnstile and that the waitlist is open.
 * Throws `InvalidInputError` (bad address, box not ticked),
 * `WaitlistBusyError`, or the sender's error when the email wasn't accepted;
 * the links of the last email that did go out then keep working.
 */
export async function joinWaitlist(db: Database, sender: EmailSender, input: JoinWaitlistInput, now: number = Date.now()): Promise<JoinWaitlistOutcome> {
  const parsed = waitlistEmail.safeParse(input.email);
  if (!parsed.success) throw new InvalidInputError("email");
  if (input.adultAttested !== true) throw new InvalidInputError("adultAttested");
  const email = parsed.data;
  const at = new Date(now);

  let [row] = await db.select().from(waitlistEntry).where(eq(waitlistEntry.email, email));
  if (!row) {
    // One statement, so the hourly cap is checked and the row claimed together:
    // requests arriving at once can't each count below the cap and all insert.
    await db.run(sql`
      INSERT INTO waitlist_entry (id, email, adult_attested_at, created_at, emails_sent, email_window_started_at)
      SELECT ${crypto.randomUUID()}, ${email}, ${now}, ${now}, 0, ${now}
      WHERE (SELECT count(*) FROM waitlist_entry WHERE created_at > ${now - hourMs}) < ${waitlistPeriods.maxNewAddressesPerHour}
      ON CONFLICT (email) DO NOTHING`);
    [row] = await db.select().from(waitlistEntry).where(eq(waitlistEntry.email, email));
    if (!row) throw new WaitlistBusyError();
  }

  const windowOpen = now - row.emailWindowStartedAt.getTime() < waitlistPeriods.confirmationEmailWindowHours * hourMs;
  const sentInWindow = windowOpen ? row.emailsSent : 0;
  if (sentInWindow >= waitlistPeriods.maxConfirmationEmails) return "email_limit_reached";

  const confirmed = row.confirmedAt !== null;
  const leaveSecret = newSecret();
  const confirmSecret = confirmed ? null : newSecret();
  const leaveTokenHash = await hashSecret(leaveSecret);
  const confirmTokenHash = confirmSecret === null ? null : await hashSecret(confirmSecret);
  // Guarded on the count we read, so two submits at once can't both send.
  const claimed = await db
    .update(waitlistEntry)
    .set({
      leaveTokenHash,
      emailsSent: sentInWindow + 1,
      emailWindowStartedAt: windowOpen ? row.emailWindowStartedAt : at,
      ...(confirmTokenHash === null
        ? {}
        : {
            confirmTokenHash,
            confirmExpiresAt: new Date(now + waitlistPeriods.confirmLinkHours * hourMs),
            // A new sign-up restarts the 7 days and records the box ticked now.
            adultAttestedAt: at,
            createdAt: at,
          }),
    })
    .where(
      and(
        eq(waitlistEntry.id, row.id),
        eq(waitlistEntry.emailsSent, row.emailsSent),
        confirmed ? isNotNull(waitlistEntry.confirmedAt) : isNull(waitlistEntry.confirmedAt),
      ),
    )
    .returning({ id: waitlistEntry.id });
  if (claimed.length === 0) return "email_limit_reached";

  const leaveUrl = link(input.baseURL, waitlistLeavePath, formatToken(row.id, leaveSecret));
  const message =
    confirmSecret === null
      ? waitlistAlreadyJoinedEmail(email, leaveUrl)
      : waitlistConfirmationEmail(email, link(input.baseURL, waitlistConfirmPath, formatToken(row.id, confirmSecret)), leaveUrl);
  try {
    await trackedSender(db, sender).send(message);
  } catch (error) {
    // The email didn't go, so the links in it reach nobody. Put back the links
    // from the last email that did (and the send count), so they keep working
    // and a failing provider can't use up the address's allowance. Only if no
    // newer submit has replaced our links meanwhile.
    await db
      .update(waitlistEntry)
      .set({
        leaveTokenHash: row.leaveTokenHash,
        emailsSent: row.emailsSent,
        emailWindowStartedAt: row.emailWindowStartedAt,
        ...(confirmTokenHash === null ? {} : { confirmTokenHash: row.confirmTokenHash, confirmExpiresAt: row.confirmExpiresAt }),
      })
      .where(and(eq(waitlistEntry.id, row.id), eq(waitlistEntry.leaveTokenHash, leaveTokenHash)));
    throw error;
  }
  return confirmSecret === null ? "already_joined_sent" : "confirmation_sent";
}

export type ConfirmWaitlistResult =
  /** The address just joined the list, or had already joined with this same link. `email` is shown to the person holding the link. */
  | { readonly status: "confirmed" | "already_confirmed"; readonly email: string }
  /** The right link, opened after its 24 hours. */
  | { readonly status: "expired" }
  /** Not a link we issued, or one replaced by a newer email, or its address is gone. */
  | { readonly status: "invalid" };

/**
 * The confirmation link was opened. Puts the address on the list if the
 * token is this row's newest, unexpired link. A link works once: opening it
 * again changes nothing and answers `already_confirmed`.
 */
export async function confirmWaitlist(db: Database, token: unknown, now: number = Date.now()): Promise<ConfirmWaitlistResult> {
  const parsed = parseToken(token);
  if (!parsed) return { status: "invalid" };
  const given = await hashSecret(parsed.secret);
  const [row] = await db
    .select({
      email: waitlistEntry.email,
      confirmedAt: waitlistEntry.confirmedAt,
      confirmTokenHash: waitlistEntry.confirmTokenHash,
      confirmExpiresAt: waitlistEntry.confirmExpiresAt,
    })
    .from(waitlistEntry)
    .where(eq(waitlistEntry.id, parsed.entryId));
  if (!hashesMatch(row?.confirmTokenHash, given) || !row) return { status: "invalid" };
  if (row.confirmedAt !== null) return { status: "already_confirmed", email: row.email };
  if (row.confirmExpiresAt === null || row.confirmExpiresAt.getTime() <= now) return { status: "expired" };
  const updated = await db
    .update(waitlistEntry)
    .set({ confirmedAt: new Date(now) })
    .where(
      and(
        eq(waitlistEntry.id, parsed.entryId),
        isNull(waitlistEntry.confirmedAt),
        eq(waitlistEntry.confirmTokenHash, given),
        gt(waitlistEntry.confirmExpiresAt, new Date(now)),
      ),
    )
    .returning({ id: waitlistEntry.id });
  if (updated.length > 0) return { status: "confirmed", email: row.email };
  // Nothing changed, so something else got there first. Only "the same link
  // opened twice at once" means the address is on the list; a newer email
  // replacing this link, or the address leaving or being deleted, does not.
  const [after] = await db
    .select({ confirmedAt: waitlistEntry.confirmedAt, confirmTokenHash: waitlistEntry.confirmTokenHash })
    .from(waitlistEntry)
    .where(eq(waitlistEntry.id, parsed.entryId));
  if (after && after.confirmedAt !== null && hashesMatch(after.confirmTokenHash, given)) return { status: "already_confirmed", email: row.email };
  return { status: "invalid" };
}

/** SQL: the row a leave token names, if the secret's hash is its newest. */
async function matchLeaveToken(db: Database, token: unknown): Promise<{ entryId: string; hash: string } | null> {
  const parsed = parseToken(token);
  if (!parsed) return null;
  const given = await hashSecret(parsed.secret);
  const [row] = await db.select({ leaveTokenHash: waitlistEntry.leaveTokenHash }).from(waitlistEntry).where(eq(waitlistEntry.id, parsed.entryId));
  return hashesMatch(row?.leaveTokenHash, given) ? { entryId: parsed.entryId, hash: given } : null;
}

/**
 * Whether a "leave the waitlist" link still names an address, for the page
 * that asks "leave?" before anything is deleted (so a mail scanner that
 * opens the link deletes nothing). Says nothing else about the row.
 */
export async function checkWaitlistLeaveLink(db: Database, token: unknown): Promise<boolean> {
  return (await matchLeaveToken(db, token)) !== null;
}

/**
 * Leave the waitlist: deletes the address's row, confirmed or not. The link
 * from the newest waitlist email to that address. `left` once; the same link
 * again is `invalid` (the row is gone).
 */
export async function leaveWaitlist(db: Database, token: unknown): Promise<"left" | "invalid"> {
  const match = await matchLeaveToken(db, token);
  if (!match) return "invalid";
  const deleted = await db
    .delete(waitlistEntry)
    .where(and(eq(waitlistEntry.id, match.entryId), eq(waitlistEntry.leaveTokenHash, match.hash)))
    .returning({ id: waitlistEntry.id });
  return deleted.length > 0 ? "left" : "invalid";
}

/**
 * The statement, for the account deletion's batch (SS-165), that takes the
 * family's parents off the waitlist too: a parent who deletes everything
 * shouldn't stay on a mailing list. Runs before the parent rows go, under the
 * batch's guard (still pending, not on legal hold).
 */
export function waitlistDeletionStatement(db: Database, familyId: string, guard: SQL) {
  return db.delete(waitlistEntry).where(sql`${waitlistEntry.email} IN (SELECT lower(email) FROM parent_user WHERE family_id = ${familyId}) AND ${guard}`);
}

export interface WaitlistPurgeResult {
  /** Addresses never confirmed, deleted 7 days after they were entered. */
  readonly unconfirmed: number;
  /** Confirmed addresses deleted 24 months after confirming. */
  readonly expired: number;
  /** Confirmation links past their 24 hours, cleared from rows that stay. */
  readonly linksCleared: number;
}

/**
 * The nightly waitlist rule (`retention.purgeWaitlist`, the retention job
 * only): deletes addresses past their period (`waitlistPeriods`) and clears
 * confirmation links that ran out. Idempotent; returns counts only, never an
 * address; throws on a D1 error, so the sweep alerts.
 */
export async function purgeWaitlist(ctx: AccessContext, now: number = Date.now()): Promise<WaitlistPurgeResult> {
  await authorize(ctx, "retention.purgeWaitlist", { type: "database" }, { type: "waitlist_entry", id: null });
  const unconfirmed = await ctx.db
    .delete(waitlistEntry)
    .where(and(isNull(waitlistEntry.confirmedAt), lte(waitlistEntry.createdAt, new Date(now - daysToMs(waitlistPeriods.unconfirmedDays)))))
    .returning({ id: waitlistEntry.id });
  const expired = await ctx.db
    .delete(waitlistEntry)
    .where(lte(waitlistEntry.confirmedAt, new Date(now - daysToMs(waitlistPeriods.confirmedDays))))
    .returning({ id: waitlistEntry.id });
  const links = await ctx.db
    .update(waitlistEntry)
    .set({ confirmTokenHash: null, confirmExpiresAt: null })
    .where(lte(waitlistEntry.confirmExpiresAt, new Date(now)))
    .returning({ id: waitlistEntry.id });
  return { unconfirmed: unconfirmed.length, expired: expired.length, linksCleared: links.length };
}
