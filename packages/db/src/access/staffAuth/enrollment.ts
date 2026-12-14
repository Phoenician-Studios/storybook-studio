import { createOTP } from "@better-auth/utils/otp";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { staffAuthAccount, staffEnrollment, staffTwoFactor, staffUser } from "../../schema";
import type { Database } from "../db";
import { hashEnrollmentToken } from "./accounts";
import { staffAuthEventInsert } from "./events";
import { generateRecoveryCodes, hashRecoveryCode } from "./recoveryCodes";
import { staffMinPasswordLength, type StaffAuth } from "./staffAuth";

// Staff enrollment (SS-171): the staff member opens the one-time link from
// the operator CLI, sets a password, adds the TOTP secret to an
// authenticator app and proves it with a code. Only then does the account
// get a password, a second factor and `two_factor_enabled`, in one batch, so
// no account can ever sign in with a password alone. The recovery codes are
// returned once, here, and stored only as hashes. The operator never sees the
// password, the TOTP secret or the codes.

export class StaffEnrollmentRefusedError extends Error {
  override readonly name = "StaffEnrollmentRefusedError";
  constructor(readonly reason: "invalid_link" | "invalid_code" | "weak_password") {
    super(`Staff enrollment refused: ${reason}`);
  }
}

export const enrollmentToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const staffPassword = z.string().min(staffMinPasswordLength).max(128);
export const totpCode = z.string().regex(/^\d{6}$/);

export interface StaffEnrollmentSetup {
  readonly handle: string;
  /** The otpauth:// URI for an authenticator app (as a QR code or a link). */
  readonly totpUri: string;
  /** The same secret in Base32, for typing into the app by hand. */
  readonly setupKey: string;
  readonly expiresAt: Date;
}

async function openEnrollment(db: Database, token: string, now: number) {
  if (!enrollmentToken.safeParse(token).success) return null;
  const [row] = await db
    .select({
      id: staffEnrollment.id,
      staffUserId: staffEnrollment.staffUserId,
      pendingSecret: staffEnrollment.pendingSecret,
      expiresAt: staffEnrollment.expiresAt,
      handle: staffUser.handle,
      email: staffUser.email,
    })
    .from(staffEnrollment)
    .innerJoin(staffUser, eq(staffUser.id, staffEnrollment.staffUserId))
    .where(
      and(
        eq(staffEnrollment.tokenHash, await hashEnrollmentToken(token)),
        gt(staffEnrollment.expiresAt, new Date(now)),
        isNull(staffUser.disabledAt),
        eq(staffUser.twoFactorEnabled, false),
      ),
    );
  return row ?? null;
}

function otp(secret: string) {
  return createOTP(secret, { digits: 6, period: 30 });
}

async function issuer(auth: StaffAuth): Promise<string> {
  return (await auth.$context).appName;
}

/**
 * Step 1: open the link. Creates the TOTP secret the first time (kept
 * encrypted on the enrollment row) and returns it for the authenticator app;
 * opening the link again returns the same secret. Refuses an unknown, used,
 * expired or disabled link with one reason, `invalid_link`.
 */
export async function startStaffEnrollment(auth: StaffAuth, db: Database, token: string, now: number = Date.now()): Promise<StaffEnrollmentSetup> {
  const row = await openEnrollment(db, token, now);
  if (!row) throw new StaffEnrollmentRefusedError("invalid_link");
  const ctx = await auth.$context;
  let secret: string;
  if (row.pendingSecret) {
    secret = await symmetricDecrypt({ key: ctx.secretConfig, data: row.pendingSecret });
  } else {
    // 32 random characters, as Better Auth's own enable endpoint makes them.
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    secret = Array.from(bytes, (b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"[b % 62]).join("");
    await db
      .update(staffEnrollment)
      .set({ pendingSecret: await symmetricEncrypt({ key: ctx.secretConfig, data: secret }) })
      .where(and(eq(staffEnrollment.id, row.id), isNull(staffEnrollment.pendingSecret)));
    // Another tab may have set it first: use whichever is stored.
    const [stored] = await db.select({ pendingSecret: staffEnrollment.pendingSecret }).from(staffEnrollment).where(eq(staffEnrollment.id, row.id));
    if (!stored?.pendingSecret) throw new StaffEnrollmentRefusedError("invalid_link");
    secret = await symmetricDecrypt({ key: ctx.secretConfig, data: stored.pendingSecret });
  }
  const totpUri = otp(secret).url(await issuer(auth), row.handle);
  const setupKey = new URL(totpUri).searchParams.get("secret") ?? "";
  return { handle: row.handle, totpUri, setupKey, expiresAt: row.expiresAt };
}

/**
 * Step 2: finish. Checks the TOTP code against the pending secret, then in
 * one batch: the password hash, the second factor (secret encrypted,
 * recovery codes hashed), `two_factor_enabled`, the link deleted and an
 * `enrolled` audit event. Returns the recovery codes, the only time they
 * exist in clear.
 */
export async function completeStaffEnrollment(
  auth: StaffAuth,
  db: Database,
  input: { readonly token: string; readonly password: string; readonly code: string },
  secretKey: string,
  now: number = Date.now(),
): Promise<{ readonly handle: string; readonly recoveryCodes: string[] }> {
  if (!staffPassword.safeParse(input.password).success) throw new StaffEnrollmentRefusedError("weak_password");
  const row = await openEnrollment(db, input.token, now);
  if (!row?.pendingSecret) throw new StaffEnrollmentRefusedError("invalid_link");
  const ctx = await auth.$context;
  const secret = await symmetricDecrypt({ key: ctx.secretConfig, data: row.pendingSecret });
  if (!totpCode.safeParse(input.code).success || !(await otp(secret).verify(input.code))) {
    throw new StaffEnrollmentRefusedError("invalid_code");
  }
  const recoveryCodes = generateRecoveryCodes();
  const hashes = await Promise.all(recoveryCodes.map((code) => hashRecoveryCode(secretKey, code)));
  const passwordHash = await ctx.password.hash(input.password);
  const at = new Date(now);
  // One batch (a D1 transaction). staff_two_factor allows one row per account,
  // so if another request finished this enrollment first, the whole batch
  // fails and nothing of this one is kept.
  try {
    await db.batch([
    db.insert(staffAuthAccount).values({
      staffUserId: row.staffUserId,
      accountId: row.staffUserId,
      providerId: "credential",
      password: passwordHash,
      createdAt: at,
      updatedAt: at,
    }),
    db.insert(staffTwoFactor).values({
      staffUserId: row.staffUserId,
      secret: await symmetricEncrypt({ key: ctx.secretConfig, data: secret }),
      backupCodes: JSON.stringify(hashes),
      verified: true,
    }),
    db.update(staffUser).set({ twoFactorEnabled: true, updatedAt: at }).where(eq(staffUser.id, row.staffUserId)),
    db.delete(staffEnrollment).where(eq(staffEnrollment.id, row.id)),
    staffAuthEventInsert(db, { kind: "enrolled", staffUserId: row.staffUserId, staffHandle: row.handle, byHandle: "self" }, now),
    ]);
  } catch {
    throw new StaffEnrollmentRefusedError("invalid_link");
  }
  return { handle: row.handle, recoveryCodes };
}
