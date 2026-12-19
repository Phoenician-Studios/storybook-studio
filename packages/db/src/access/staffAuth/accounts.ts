import { staffAuthPeriods } from "@storybook-studio/policy";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { staffAuthAccount, staffAuthSession, staffEnrollment, staffTwoFactor, staffUser } from "../../schema";
import type { Database } from "../db";
import { staffAuthEventInsert } from "./events";

// Staff accounts (SS-171), for the operator CLI (packages/db/scripts/staff-account)
// only: never reachable from the app, and there is no staff sign-up. Who may
// run the CLI is whoever holds Cloudflare credentials with D1 access to the
// environment, as for the legal-hold CLI. Each change writes a
// staff_auth_event row in the same batch, with the operator's handle.
//
// Like parent and staff sign-in, this is session-layer provisioning that
// runs before any staff actor exists (the first account can't be created by
// staff), so it doesn't go through can(). It touches only the staff tables.

/** A staff handle: short, lowercase, never a name or an email. The same pattern the legal-hold CLI takes. */
export const staffHandlePattern = /^[a-z][a-z0-9-]{2,31}$/;
export const staffHandle = z.string().regex(staffHandlePattern, "a staff handle is 3-32 lowercase letters, digits and dashes, starting with a letter");
export const staffEmail = z.email().max(254).transform((s) => s.trim().toLowerCase());

export type StaffAccountRefusal = "handle_taken" | "email_taken" | "not_found" | "already_enrolled" | "disabled" | "already_disabled";

export class StaffAccountRefusedError extends Error {
  override readonly name = "StaffAccountRefusedError";
  constructor(readonly reason: StaffAccountRefusal) {
    super(`Staff account change refused: ${reason}`);
  }
}

export type StaffAccountStatus = "enrollment_pending" | "active" | "disabled";

export interface StaffAccountView {
  readonly handle: string;
  readonly role: "admin";
  readonly status: StaffAccountStatus;
  readonly createdAt: Date;
  readonly lastSignedInAt: Date | null;
  readonly disabledAt: Date | null;
}

export interface StaffEnrollmentLink {
  readonly handle: string;
  /** The one-time token for the link. Shown once to the operator; only its SHA-256 is stored. */
  readonly token: string;
  readonly expiresAt: Date;
}

/** SHA-256 hex of an enrollment token, as stored in staff_enrollment.token_hash. */
export async function hashEnrollmentToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function statusOf(row: { twoFactorEnabled: boolean; disabledAt: Date | null }): StaffAccountStatus {
  if (row.disabledAt !== null) return "disabled";
  return row.twoFactorEnabled ? "active" : "enrollment_pending";
}

async function findByHandle(db: Database, handle: string) {
  const [row] = await db
    .select({ id: staffUser.id, handle: staffUser.handle, twoFactorEnabled: staffUser.twoFactorEnabled, disabledAt: staffUser.disabledAt })
    .from(staffUser)
    .where(eq(staffUser.handle, handle));
  return row ?? null;
}

/**
 * Whether a handle is taken: by an account, or by any record that still
 * names it (the staff audit trail, legal holds and their events). Handles
 * are how those records say who acted, so a removed member's handle can't
 * go to someone new while any of them remains; once the nightly sweep has
 * deleted the last one, nothing could be misattributed. No separate list of
 * retired handles is kept (it would never expire). A new table that records
 * staff handles must be added here.
 */
async function handleTaken(db: Database, handle: string): Promise<boolean> {
  const [row] = await db.all<{ taken: number }>(sql`SELECT (
      EXISTS (SELECT 1 FROM staff_user WHERE handle = ${handle})
      OR EXISTS (SELECT 1 FROM staff_auth_event WHERE staff_handle = ${handle} OR by_handle = ${handle})
      OR EXISTS (SELECT 1 FROM legal_hold WHERE set_by = ${handle} OR cleared_by = ${handle})
      OR EXISTS (SELECT 1 FROM legal_hold_event WHERE actor_id = ${handle})
      OR EXISTS (SELECT 1 FROM staff_view_session WHERE staff_handle = ${handle})
    ) AS taken`);
  return Number(row?.taken ?? 0) === 1;
}

/**
 * Create a staff account (admin role) and its enrollment link. The account
 * has no password and no second factor until the staff member opens the
 * link (./enrollment.ts), so it can't sign in before then.
 */
export async function createStaffAccount(
  db: Database,
  input: { readonly handle: string; readonly email: string; readonly operator: string },
  now: number = Date.now(),
): Promise<StaffEnrollmentLink> {
  const handle = staffHandle.parse(input.handle);
  const email = staffEmail.parse(input.email);
  const operator = staffHandle.parse(input.operator);
  if (await handleTaken(db, handle)) throw new StaffAccountRefusedError("handle_taken");
  const [byEmail] = await db.select({ id: staffUser.id }).from(staffUser).where(eq(staffUser.email, email));
  if (byEmail) throw new StaffAccountRefusedError("email_taken");
  const id = crypto.randomUUID();
  const token = newToken();
  const expiresAt = new Date(now + staffAuthPeriods.enrollmentHours * 3_600_000);
  await db.batch([
    db.insert(staffUser).values({ id, handle, name: handle, email, role: "admin", createdAt: new Date(now), updatedAt: new Date(now) }),
    db.insert(staffEnrollment).values({ staffUserId: id, tokenHash: await hashEnrollmentToken(token), expiresAt, createdAt: new Date(now) }),
    staffAuthEventInsert(db, { kind: "account_created", staffUserId: id, staffHandle: handle, byHandle: operator }, now),
  ]);
  return { handle, token, expiresAt };
}

/**
 * Issue a new enrollment link: for a link that ran out, or a lost
 * authenticator. Removes the password, the second factor and every session,
 * so the old factors stop working at once, and replaces any earlier link.
 */
export async function resetStaffEnrollment(
  db: Database,
  input: { readonly handle: string; readonly operator: string },
  now: number = Date.now(),
): Promise<StaffEnrollmentLink> {
  const handle = staffHandle.parse(input.handle);
  const operator = staffHandle.parse(input.operator);
  const row = await findByHandle(db, handle);
  if (!row) throw new StaffAccountRefusedError("not_found");
  if (row.disabledAt !== null) throw new StaffAccountRefusedError("disabled");
  const token = newToken();
  const expiresAt = new Date(now + staffAuthPeriods.enrollmentHours * 3_600_000);
  await db.batch([
    db.delete(staffAuthSession).where(eq(staffAuthSession.staffUserId, row.id)),
    db.delete(staffAuthAccount).where(eq(staffAuthAccount.staffUserId, row.id)),
    db.delete(staffTwoFactor).where(eq(staffTwoFactor.staffUserId, row.id)),
    db.delete(staffEnrollment).where(eq(staffEnrollment.staffUserId, row.id)),
    db.update(staffUser).set({ twoFactorEnabled: false, updatedAt: new Date(now) }).where(eq(staffUser.id, row.id)),
    db.insert(staffEnrollment).values({ staffUserId: row.id, tokenHash: await hashEnrollmentToken(token), expiresAt, createdAt: new Date(now) }),
    staffAuthEventInsert(db, { kind: "enrollment_reissued", staffUserId: row.id, staffHandle: handle, byHandle: operator }, now),
  ]);
  return { handle, token, expiresAt };
}

/**
 * Disable an account at once (someone leaves, or a device is stolen): every
 * session and enrollment link goes, sign-in is refused. The account is
 * deleted automatically 30 days later (the nightly sweep), or at once with
 * `removeStaffAccount`.
 */
export async function disableStaffAccount(
  db: Database,
  input: { readonly handle: string; readonly operator: string },
  now: number = Date.now(),
): Promise<void> {
  const handle = staffHandle.parse(input.handle);
  const operator = staffHandle.parse(input.operator);
  const row = await findByHandle(db, handle);
  if (!row) throw new StaffAccountRefusedError("not_found");
  if (row.disabledAt !== null) throw new StaffAccountRefusedError("already_disabled");
  await db.batch([
    db
      .update(staffUser)
      .set({ disabledAt: new Date(now), updatedAt: new Date(now) })
      .where(and(eq(staffUser.id, row.id), isNull(staffUser.disabledAt))),
    db.delete(staffAuthSession).where(eq(staffAuthSession.staffUserId, row.id)),
    db.delete(staffEnrollment).where(eq(staffEnrollment.staffUserId, row.id)),
    staffAuthEventInsert(db, { kind: "disabled", staffUserId: row.id, staffHandle: handle, byHandle: operator }, now),
  ]);
}

/**
 * Delete an account now, with its password, second factor, sessions and
 * enrollment link (cascade). The audit trail keeps the handle for a year.
 */
export async function removeStaffAccount(
  db: Database,
  input: { readonly handle: string; readonly operator: string },
  now: number = Date.now(),
): Promise<void> {
  const handle = staffHandle.parse(input.handle);
  const operator = staffHandle.parse(input.operator);
  const row = await findByHandle(db, handle);
  if (!row) throw new StaffAccountRefusedError("not_found");
  await db.batch([
    db.delete(staffUser).where(eq(staffUser.id, row.id)),
    staffAuthEventInsert(db, { kind: "removed", staffUserId: row.id, staffHandle: handle, byHandle: operator }, now),
  ]);
}

/** Every staff account, by handle. No email, password, secret or code. */
export async function listStaffAccounts(db: Database): Promise<StaffAccountView[]> {
  const rows = await db
    .select({
      handle: staffUser.handle,
      role: staffUser.role,
      twoFactorEnabled: staffUser.twoFactorEnabled,
      disabledAt: staffUser.disabledAt,
      createdAt: staffUser.createdAt,
      lastSignedInAt: staffUser.lastSignedInAt,
    })
    .from(staffUser)
    .orderBy(staffUser.handle);
  return rows.map((r) => ({
    handle: r.handle,
    role: r.role,
    status: statusOf(r),
    createdAt: r.createdAt,
    lastSignedInAt: r.lastSignedInAt,
    disabledAt: r.disabledAt,
  }));
}

/**
 * Whether a handle names an active (enrolled, not disabled) admin account in
 * this database. The legal-hold CLI checks its `--staff` handle with this.
 * It catches a mistyped or unknown handle; it doesn't prove who is typing.
 */
export async function isActiveStaffHandle(db: Database, handle: string): Promise<boolean> {
  if (!staffHandlePattern.test(handle)) return false;
  const row = await findByHandle(db, handle);
  return row !== null && statusOf(row) === "active";
}
