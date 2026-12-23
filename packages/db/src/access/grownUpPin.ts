import { isAPIError } from "better-auth/api";
import { and, count, eq, gt, isNotNull, lte } from "drizzle-orm";
import { auditLog, authAccount, childProfile, childSession, grownUpAttempt, grownUpUnlock, parentUser } from "../schema";
import type { grownUpAttemptKinds } from "../schema/enums";
import { resolveSession, type VerifiedSession } from "./auth/session";
import { minPasswordLength, type ParentAuth } from "./auth/parentAuth";
import { authorize } from "./authorize";
import { hashChildPin, verifyChildPin } from "./childPin";
import type { AccessContext } from "./context";
import type { Database } from "./db";
import { AccessDeniedError, InvalidInputError } from "./errors";
import { loadFamilyScope } from "./loaders";

// The grown-up PIN (SS-65): a separate 4-digit PIN that opens the parent
// approval gate on one session (one device) and lets the parent leave kid
// mode. Product plan §3.5 and §7. While the gate is open, the session's
// parent actor has `grownUpPinVerified`, which the policy needs for
// approving, sharing, publishing, inviting, printing, deleting the family,
// changing consent and changing a child's AI level.
//
// - The PIN is hashed like a child PIN (PBKDF2, ./childPin.ts) into
//   parent_user.grown_up_pin_hash, and is never stored, returned or logged.
// - Setting or changing it needs the account password (checked by Better
//   Auth), never the old PIN, so a forgotten PIN can always be replaced.
// - A parent who signed up with Google (SS-213) has no password. They choose
//   one with their first PIN, so there is always one to replace a forgotten
//   PIN with and to delete the account.
// - It must differ from every child PIN in the family, so a child who knows
//   their own PIN can't open the gate.
// - PIN and password attempts are rate-limited per parent, with a lockout.
//
// Like kid mode (./kidMode.ts), these work from the request's session: the
// actor is the session's parent, also while the device is in kid mode, and
// every function goes through authorize() first.

/** A grown-up PIN: exactly 4 digits. */
export const grownUpPinPattern = /^[0-9]{4}$/;
/** At most this many wrong PINs (or passwords) in `grownUpWindowMs`; then the parent is locked out until the window passes. */
export const maxGrownUpAttempts = 5;
/** The rate-limit window, which is also the longest lockout. */
export const grownUpWindowMs = 15 * 60 * 1000;
/** How long the approval gate stays open on a session after the PIN is entered. */
export const grownUpUnlockTtlMs = 10 * 60 * 1000;

type AttemptKind = (typeof grownUpAttemptKinds)[number];

/**
 * PINs too easy to guess: one digit four times (1111) or a run up or down
 * (1234, 9876). Refused when setting the PIN.
 */
export function isWeakGrownUpPin(pin: string): boolean {
  const digits = [...pin].map(Number);
  const steps = digits.slice(1).map((d, i) => d - (digits[i] ?? 0));
  return steps.every((s) => s === 0) || steps.every((s) => s === 1) || steps.every((s) => s === -1);
}

/** Where the parent's grown-up PIN stands, for the screens. Never the hash. */
export interface GrownUpPinStatus {
  /** The parent has set a grown-up PIN. Parents made before SS-65 haven't yet. */
  readonly isSet: boolean;
  /** The approval gate is open on this session right now. */
  readonly unlocked: boolean;
  /** The parent has no account password yet (they signed up with Google, SS-213), so setting the PIN also chooses one. */
  readonly needsPassword: boolean;
}

async function hasAccountPassword(db: Database, parentUserId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: authAccount.id })
    .from(authAccount)
    .where(and(eq(authAccount.parentUserId, parentUserId), eq(authAccount.providerId, "credential"), isNotNull(authAccount.password)));
  return row !== undefined;
}

/** The signed-in parent's own grown-up PIN status. Parents of the family only. */
export async function getGrownUpPinStatus(ctx: AccessContext, familyId: string): Promise<GrownUpPinStatus> {
  const family = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "family.read", { type: "family", family }, { type: "family", id: familyId });
  if (ctx.actor.kind !== "parent") throw new Error("family.read allowed a non-parent");
  const [row] = await ctx.db
    .select({ hash: parentUser.grownUpPinHash })
    .from(parentUser)
    .where(and(eq(parentUser.id, ctx.actor.parentUserId), eq(parentUser.familyId, familyId)));
  const isSet = row !== undefined && row.hash !== null;
  const needsPassword = !(await hasAccountPassword(ctx.db, ctx.actor.parentUserId));
  return { isSet, unlocked: isSet && ctx.actor.grownUpPinVerified, needsPassword };
}

/** The session's parent, authorized for `action` on their own family. */
async function authorizeSession(
  db: Database,
  session: VerifiedSession,
  action: "grownUpPin.set" | "grownUpPin.unlock",
): Promise<void> {
  const { familyId } = session.parent;
  const family = await loadFamilyScope(db, familyId);
  await authorize({ db, actor: session.parent }, action, { type: "family", family }, { type: "family", id: familyId });
}

/**
 * Record an attempt before checking it, then count the parent's attempts of
 * that kind in the window, so parallel guesses can't slip past the limit.
 * Over the limit, the attempt is taken back (so waiting out the window always
 * works) and null is returned: the answer must not be checked.
 */
async function recordAttempt(db: Database, parentUserId: string, kind: AttemptKind, now: number): Promise<number | null> {
  const id = crypto.randomUUID();
  await db.batch([
    // Prune every parent's attempts once they fall out of the window.
    db.delete(grownUpAttempt).where(lte(grownUpAttempt.createdAt, new Date(now - grownUpWindowMs))),
    db.insert(grownUpAttempt).values({ id, parentUserId, kind, createdAt: new Date(now) }),
  ]);
  const [counted] = await db
    .select({ n: count() })
    .from(grownUpAttempt)
    .where(
      and(
        eq(grownUpAttempt.parentUserId, parentUserId),
        eq(grownUpAttempt.kind, kind),
        gt(grownUpAttempt.createdAt, new Date(now - grownUpWindowMs)),
      ),
    );
  const attempts = counted?.n ?? 0;
  if (attempts > maxGrownUpAttempts) {
    await db.delete(grownUpAttempt).where(eq(grownUpAttempt.id, id));
    return null;
  }
  return attempts;
}

/** The audit row for a lockout: IDs and the count only. */
function lockoutAudit(db: Database, session: VerifiedSession, kind: AttemptKind) {
  return db.insert(auditLog).values({
    familyId: session.parent.familyId,
    actorType: "parent",
    actorId: session.parent.parentUserId,
    action: "grown_up_pin.locked_out",
    resourceType: "parent_user",
    resourceId: session.parent.parentUserId,
    metadata: { kind, attempts: maxGrownUpAttempts },
  });
}

/** Open the approval gate on this session, replacing any earlier unlock. */
function openGate(db: Database, session: VerifiedSession, now: number) {
  return [
    db.delete(grownUpUnlock).where(eq(grownUpUnlock.authSessionId, session.sessionId)),
    db.insert(grownUpUnlock).values({
      authSessionId: session.sessionId,
      parentUserId: session.parent.parentUserId,
      familyId: session.parent.familyId,
      expiresAt: new Date(now + grownUpUnlockTtlMs),
      createdAt: new Date(now),
      updatedAt: new Date(now),
    }),
  ] as const;
}

async function passwordMatches(auth: ParentAuth, headers: Headers, password: string): Promise<boolean> {
  try {
    await auth.api.verifyPassword({ body: { password }, headers });
    return true;
  } catch (error) {
    // Better Auth answers a wrong password (or a session it won't accept) with an API error.
    if (isAPIError(error)) return false;
    throw error;
  }
}

export type AccountPasswordCheck = "ok" | "wrong_password" | "rate_limited";

/**
 * Check the session parent's account password, rate-limited and locked out
 * like the PIN (the `password` attempts the PIN change uses). Internal to the
 * data-access modules (SS-165, deleting the account): the caller authorizes
 * first. A right password clears the parent's password attempts. The
 * password is never stored, returned or logged.
 */
export async function checkAccountPassword(
  auth: ParentAuth,
  db: Database,
  session: VerifiedSession,
  headers: Headers,
  password: string,
): Promise<AccountPasswordCheck> {
  const { parentUserId } = session.parent;
  const attempts = await recordAttempt(db, parentUserId, "password", Date.now());
  if (attempts === null) return "rate_limited";
  if (!(await passwordMatches(auth, headers, password))) {
    if (attempts === maxGrownUpAttempts) await lockoutAudit(db, session, "password");
    return "wrong_password";
  }
  await db.delete(grownUpAttempt).where(and(eq(grownUpAttempt.parentUserId, parentUserId), eq(grownUpAttempt.kind, "password")));
  return "ok";
}

export type SetGrownUpPinResult = "saved" | "wrong_password" | "weak_password" | "rate_limited" | "weak_pin" | "matches_child_pin";

export interface NewGrownUpPin {
  /** The account password, or the one a Google parent chooses with their first PIN. Better Auth checks or hashes it; never stored or logged here. */
  readonly password: string;
  /** The new 4-digit PIN. Hashed here; only the hash is stored. */
  readonly pin: string;
}

/**
 * Set or change the signed-in parent's grown-up PIN (SS-65). Steps:
 *
 * 1. A verified parent session that is not in kid mode; otherwise
 *    `AccessDeniedError("not_found")`. A device handed to a child can't set it.
 * 2. `authorize("grownUpPin.set")`: the session's parent, own family.
 * 3. The PIN must be 4 digits (`InvalidInputError`) and not trivially weak.
 * 4. The password attempt is rate-limited like PIN attempts, then checked by
 *    Better Auth. The old PIN isn't needed, so a forgotten PIN is replaced
 *    this way. A parent with no password (SS-213) chooses one here instead,
 *    only while no PIN is set: there is then no gate for it to bypass.
 * 5. The PIN must differ from every child PIN in the family.
 * 6. Stores the hash, clears the parent's attempts (ending any lockout),
 *    closes the gate on every other session, opens it on this one, and
 *    writes an audit row (IDs only), in one batch.
 *
 * Neither the PIN nor the password is stored, returned or logged.
 */
export async function setGrownUpPin(
  auth: ParentAuth,
  db: Database,
  headers: Headers,
  input: NewGrownUpPin,
): Promise<SetGrownUpPinResult> {
  const session = await resolveSession(auth, db, headers);
  if (!session || session.kidMode) throw new AccessDeniedError("not_found");
  await authorizeSession(db, session, "grownUpPin.set");
  if (typeof input.pin !== "string" || !grownUpPinPattern.test(input.pin)) throw new InvalidInputError("pin");
  if (typeof input.password !== "string" || input.password.length < 1 || input.password.length > 128) {
    throw new InvalidInputError("password");
  }
  if (isWeakGrownUpPin(input.pin)) return "weak_pin";

  const { parentUserId, familyId } = session.parent;
  const now = Date.now();
  const [current] = await db.select({ hash: parentUser.grownUpPinHash }).from(parentUser).where(eq(parentUser.id, parentUserId));
  const choosesPassword = !current?.hash && !(await hasAccountPassword(db, parentUserId));
  if (choosesPassword) {
    if (input.password.length < minPasswordLength) return "weak_password";
  } else {
    const attempts = await recordAttempt(db, parentUserId, "password", now);
    if (attempts === null) return "rate_limited";
    if (!(await passwordMatches(auth, headers, input.password))) {
      if (attempts === maxGrownUpAttempts) await lockoutAudit(db, session, "password");
      return "wrong_password";
    }
  }

  const children = await db.select({ pinHash: childProfile.pinHash }).from(childProfile).where(eq(childProfile.familyId, familyId));
  for (const child of children) {
    if (await verifyChildPin(input.pin, child.pinHash)) {
      await db.delete(grownUpAttempt).where(and(eq(grownUpAttempt.parentUserId, parentUserId), eq(grownUpAttempt.kind, "password")));
      return "matches_child_pin";
    }
  }

  const hash = await hashChildPin(input.pin);
  if (choosesPassword) await auth.api.setPassword({ body: { newPassword: input.password }, headers });
  await db.batch([
    db
      .update(parentUser)
      .set({ grownUpPinHash: hash, updatedAt: new Date(now) })
      .where(and(eq(parentUser.id, parentUserId), eq(parentUser.familyId, familyId))),
    db.delete(grownUpAttempt).where(eq(grownUpAttempt.parentUserId, parentUserId)),
    // A new PIN closes the gate everywhere else: an unlock made with the old PIN no longer counts.
    db.delete(grownUpUnlock).where(eq(grownUpUnlock.parentUserId, parentUserId)),
    ...openGate(db, session, now),
    db.insert(auditLog).values({
      familyId,
      actorType: "parent",
      actorId: parentUserId,
      action: current?.hash ? "grown_up_pin.changed" : "grown_up_pin.set",
      resourceType: "parent_user",
      resourceId: parentUserId,
      metadata: null,
    }),
  ]);
  return "saved";
}

type PinCheck = "ok" | "wrong_pin" | "locked" | "no_pin";

/** Check the session parent's PIN, through the policy and the rate limit. */
async function checkGrownUpPin(db: Database, session: VerifiedSession, pin: string, now: number): Promise<PinCheck> {
  await authorizeSession(db, session, "grownUpPin.unlock");
  if (typeof pin !== "string" || !grownUpPinPattern.test(pin)) throw new InvalidInputError("pin");
  const { parentUserId, familyId } = session.parent;
  const [row] = await db
    .select({ hash: parentUser.grownUpPinHash })
    .from(parentUser)
    .where(and(eq(parentUser.id, parentUserId), eq(parentUser.familyId, familyId)));
  if (!row?.hash) return "no_pin";

  const attempts = await recordAttempt(db, parentUserId, "pin", now);
  if (attempts === null) return "locked";
  if (await verifyChildPin(pin, row.hash)) return "ok";
  if (attempts === maxGrownUpAttempts) {
    await lockoutAudit(db, session, "pin");
    return "locked";
  }
  return "wrong_pin";
}

function clearPinAttempts(db: Database, parentUserId: string) {
  return db.delete(grownUpAttempt).where(and(eq(grownUpAttempt.parentUserId, parentUserId), eq(grownUpAttempt.kind, "pin")));
}

export type GrownUpUnlockResult = "unlocked" | "wrong_pin" | "locked" | "no_pin";

/**
 * Open the parent approval gate on this session with the grown-up PIN, for
 * `grownUpUnlockTtlMs`. Needs a verified parent session that is not in kid
 * mode (`AccessDeniedError("not_found")` otherwise; kid mode has
 * `exitKidMode`). `no_pin` when the parent hasn't set one yet, `locked`
 * after `maxGrownUpAttempts` wrong PINs in `grownUpWindowMs`. A right PIN
 * clears the parent's PIN attempts and writes an audit row (IDs only).
 */
export async function unlockGrownUpGate(auth: ParentAuth, db: Database, headers: Headers, pin: string): Promise<GrownUpUnlockResult> {
  const session = await resolveSession(auth, db, headers);
  if (!session || session.kidMode) throw new AccessDeniedError("not_found");
  const now = Date.now();
  const check = await checkGrownUpPin(db, session, pin, now);
  if (check !== "ok") return check;
  await db.batch([
    clearPinAttempts(db, session.parent.parentUserId),
    ...openGate(db, session, now),
    db.insert(auditLog).values({
      familyId: session.parent.familyId,
      actorType: "parent",
      actorId: session.parent.parentUserId,
      action: "grown_up_gate.unlocked",
      resourceType: "parent_user",
      resourceId: session.parent.parentUserId,
      metadata: null,
    }),
  ]);
  return "unlocked";
}

/** Close the approval gate on this session now. Touches only the caller's own session row. False with no session. */
export async function lockGrownUpGate(auth: ParentAuth, db: Database, headers: Headers): Promise<boolean> {
  const session = await resolveSession(auth, db, headers);
  if (!session) return false;
  await db.delete(grownUpUnlock).where(eq(grownUpUnlock.authSessionId, session.sessionId));
  return true;
}

export type ExitKidModeResult = "exited" | "wrong_pin" | "locked" | "no_pin";

/**
 * Leave kid mode on this device with the grown-up PIN (SS-65, replacing the
 * SS-64 stopgap of signing out). Needs a verified parent session in kid mode
 * (`AccessDeniedError("not_found")` otherwise). On a right PIN, in one batch:
 * the kid-mode row goes (signing out any child), the PIN attempts are
 * cleared, the approval gate opens on this session, and an audit row (IDs
 * only) is written. `no_pin` or `locked`: the grown-up signs out and back in
 * with their password instead, which always ends kid mode.
 */
export async function exitKidMode(auth: ParentAuth, db: Database, headers: Headers, pin: string): Promise<ExitKidModeResult> {
  const session = await resolveSession(auth, db, headers);
  if (!session?.kidMode) throw new AccessDeniedError("not_found");
  const now = Date.now();
  const check = await checkGrownUpPin(db, session, pin, now);
  if (check !== "ok") return check;
  await db.batch([
    db.delete(childSession).where(and(eq(childSession.id, session.kidMode.id), eq(childSession.authSessionId, session.sessionId))),
    clearPinAttempts(db, session.parent.parentUserId),
    ...openGate(db, session, now),
    db.insert(auditLog).values({
      familyId: session.parent.familyId,
      actorType: "parent",
      actorId: session.parent.parentUserId,
      action: "kid_mode.ended",
      resourceType: "parent_user",
      resourceId: session.parent.parentUserId,
      metadata: null,
    }),
  ]);
  return "exited";
}

/**
 * True if `pin` is the grown-up PIN of a parent in the family. Child PINs
 * must differ from it (SS-65), checked when a child profile is created.
 */
export async function matchesFamilyGrownUpPin(db: Database, familyId: string, pin: string): Promise<boolean> {
  const parents = await db.select({ hash: parentUser.grownUpPinHash }).from(parentUser).where(eq(parentUser.familyId, familyId));
  for (const parent of parents) {
    if (parent.hash && (await verifyChildPin(pin, parent.hash))) return true;
  }
  return false;
}

/**
 * Use up the PIN entry that opened the approval gate on this session, for an
 * action that needs the PIN each time (a share link, SS-103). Closes the gate
 * and returns true for exactly one caller: requests that arrive together all
 * saw the gate open, but only one deletes the row. False when the gate isn't
 * open (any more), and then the action must not go ahead. Touches only the
 * caller's own session row.
 */
export async function spendGrownUpUnlock(auth: ParentAuth, db: Database, headers: Headers): Promise<boolean> {
  const session = await resolveSession(auth, db, headers);
  if (!session || session.kidMode) return false;
  const spent = await db
    .delete(grownUpUnlock)
    .where(and(eq(grownUpUnlock.authSessionId, session.sessionId), gt(grownUpUnlock.expiresAt, new Date())))
    .returning({ id: grownUpUnlock.id });
  return spent.length > 0;
}
