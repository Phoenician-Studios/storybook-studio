import { and, asc, count, eq, gt, lte, sql } from "drizzle-orm";
import { auditLog, childProfile, childSession, childSignInAttempt } from "../schema";
import { resolveSession } from "./auth/session";
import type { ParentAuth } from "./auth/parentAuth";
import { authorize } from "./authorize";
import { childPinPattern, verifyChildPin } from "./childPin";
import type { AgeBand } from "./childProfiles";
import { isGranted } from "./consent/writes";
import type { Database } from "./db";
import { AccessDeniedError, InvalidInputError } from "./errors";
import { loadFamilyScope } from "./loaders";

// Child sign-in by PIN or picture password under a parent's session (SS-64).
// The parent session the device holds is the actor: the child has no
// account, email or password. The session must already be in kid mode
// (startKidMode), so the parent area is locked before a child gets the device.

/** At most this many sign-in attempts per child in `signInWindowMs`; then the child waits. */
export const maxSignInAttempts = 5;
/** The rate-limit window. Attempt rows older than this are pruned. */
export const signInWindowMs = 15 * 60 * 1000;

/** A child on the kid-mode picker: what the "who's making a book" screen shows. Never the PIN hash. */
export interface KidModeProfile {
  readonly id: string;
  readonly nickname: string;
  readonly avatar: string;
  readonly ageBand: AgeBand;
}

/**
 * The family's children for the kid-mode picker. Only on a verified parent
 * session that is in kid mode, through the policy (`childProfile.list`, the
 * session's own family). Empty for any other session.
 */
export async function listKidModeProfiles(auth: ParentAuth, db: Database, headers: Headers): Promise<KidModeProfile[]> {
  const session = await resolveSession(auth, db, headers);
  if (!session?.kidMode) return [];
  const { familyId } = session.parent;
  const family = await loadFamilyScope(db, familyId);
  await authorize({ db, actor: session.parent }, "childProfile.list", { type: "family", family }, { type: "family", id: familyId });
  // Children sign in only after VPC; before it the picker is empty.
  if (!family.consents.has("vpc")) return [];
  return db
    .select({ id: childProfile.id, nickname: childProfile.nickname, avatar: childProfile.avatar, ageBand: childProfile.ageBand })
    .from(childProfile)
    .where(eq(childProfile.familyId, familyId))
    .orderBy(asc(childProfile.createdAt));
}

export type ChildSignInResult = "signed_in" | "wrong_pin" | "rate_limited";

/**
 * Sign a child in on this device with their PIN (a picture password is the
 * same 4 digits, one picture per digit). Steps:
 *
 * 1. The request must carry a verified parent session in kid mode; otherwise
 *    `AccessDeniedError("not_found")`.
 * 2. `authorize("childProfile.signIn")` with that parent session as the
 *    actor: own family only (cross-family looks the same as a missing
 *    profile), VPC on record.
 * 3. Attempts older than the window are pruned (every child's). The
 *    attempt is recorded before the PIN is checked, then counted, so
 *    parallel guesses can't slip past the limit. Over `maxSignInAttempts` in
 *    `signInWindowMs`: `rate_limited`, without checking the PIN.
 * 4. A right PIN clears the child's attempts, signs the child in on this
 *    session and writes an audit row (IDs only), in one batch that re-checks
 *    VPC in SQL.
 *
 * The PIN is never stored, returned or logged.
 */
export async function signInChild(
  auth: ParentAuth,
  db: Database,
  headers: Headers,
  childProfileId: string,
  pin: string,
): Promise<ChildSignInResult> {
  const session = await resolveSession(auth, db, headers);
  if (!session?.kidMode) throw new AccessDeniedError("not_found");
  const ctx = { db, actor: session.parent };

  const [row] = await db
    .select({ familyId: childProfile.familyId, pinHash: childProfile.pinHash })
    .from(childProfile)
    .where(eq(childProfile.id, childProfileId));
  const resource = row
    ? ({ type: "childProfile", family: await loadFamilyScope(db, row.familyId), childProfileId } as const)
    : null;
  await authorize(ctx, "childProfile.signIn", resource, { type: "child_profile", id: childProfileId });
  if (!row) throw new Error("authorize() lets a missing profile through");
  if (!childPinPattern.test(pin)) throw new InvalidInputError("pin");

  const now = Date.now();
  const attemptId = crypto.randomUUID();
  await db.batch([
    // Prune every child's attempts once they fall out of the window, so no attempt row outlives it for long.
    db.delete(childSignInAttempt).where(lte(childSignInAttempt.createdAt, new Date(now - signInWindowMs))),
    db.insert(childSignInAttempt).values({ id: attemptId, childProfileId, createdAt: new Date(now) }),
  ]);
  const [counted] = await db
    .select({ n: count() })
    .from(childSignInAttempt)
    .where(and(eq(childSignInAttempt.childProfileId, childProfileId), gt(childSignInAttempt.createdAt, new Date(now - signInWindowMs))));
  const attempts = counted?.n ?? 0;
  if (attempts > maxSignInAttempts) {
    // Over the limit: this attempt doesn't count, so waiting out the window always works.
    await db.delete(childSignInAttempt).where(eq(childSignInAttempt.id, attemptId));
    return "rate_limited";
  }

  if (!(await verifyChildPin(pin, row.pinHash))) {
    if (attempts === maxSignInAttempts) {
      await db.insert(auditLog).values({
        familyId: row.familyId,
        actorType: "parent",
        actorId: session.parent.parentUserId,
        action: "child_sign_in.rate_limited",
        resourceType: "child_profile",
        resourceId: childProfileId,
        metadata: { attempts },
      });
    }
    return "wrong_pin";
  }

  const vpc = isGranted(row.familyId, "vpc");
  await db.batch([
    db.delete(childSignInAttempt).where(eq(childSignInAttempt.childProfileId, childProfileId)),
    db
      .update(childSession)
      .set({ childProfileId, childSignedInAt: new Date(now), updatedAt: new Date(now) })
      .where(and(eq(childSession.id, session.kidMode.id), eq(childSession.familyId, row.familyId), vpc)),
    db.insert(auditLog).select(sql`
      SELECT ${crypto.randomUUID()}, ${now}, ${row.familyId}, 'parent', ${session.parent.parentUserId}, 'child_session.started',
        'child_profile', ${childProfileId}, NULL
      WHERE ${vpc}`),
  ]);
  const [signedIn] = await db
    .select({ childProfileId: childSession.childProfileId })
    .from(childSession)
    .where(eq(childSession.id, session.kidMode.id));
  // VPC was withdrawn after authorize() and before the batch: no child was signed in.
  if (signedIn?.childProfileId !== childProfileId) throw new AccessDeniedError("consent_required");
  return "signed_in";
}
