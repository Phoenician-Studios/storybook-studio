import type { ChildActor, ParentActor } from "@storybook-studio/policy";
import { and, eq, gt, isNotNull } from "drizzle-orm";
import { authSession, childSession, grownUpUnlock, parentUser } from "../../schema";
import type { Database } from "../db";
import { loadFamilyScope } from "../loaders";
import type { ParentAuth } from "./parentAuth";

/**
 * A verified parent session, before kid mode is taken into account. Internal
 * to the data-access modules: app code only ever sees the actor that
 * `getParentActor` or `getChildActor` returns.
 */
export interface VerifiedSession {
  /** Better Auth's session ID (`auth_session.id`). Never sent to the client. */
  readonly sessionId: string;
  readonly parent: ParentActor;
  /**
   * The kid-mode row on this session, or null when kid mode is off. Its
   * `childProfileId` is null while no child is signed in, and also while the
   * family has no VPC on record.
   */
  readonly kidMode: { readonly id: string; readonly childProfileId: string | null } | null;
}

/**
 * Resolve the request's parent session. Null when there is no valid session
 * cookie, the session has expired, or the parent hasn't verified their email
 * (SS-60: the account isn't usable before that). The family ID comes from the
 * database row, never from the request.
 *
 * Read-only: this never extends the session (`disableRefresh`). Server
 * Components can't set cookies, so extending the database row here would
 * leave the browser's cookie behind. Renewal happens only through the auth
 * route (`GET /api/auth/get-session`), which sends the refreshed cookie.
 */
export async function resolveSession(auth: ParentAuth, db: Database, headers: Headers): Promise<VerifiedSession | null> {
  const session = await auth.api.getSession({ headers, query: { disableRefresh: true } });
  if (!session) return null;
  return verifiedSession(db, session.session.id, session.user.id);
}

/**
 * The same verified session, found again by its `auth_session.id` alone
 * (SS-121): for a live editing room that checked the cookie when the
 * WebSocket opened and must re-check, while the socket stays open, that the
 * session still exists, hasn't expired and is in the same kid-mode state.
 * Null when the row is gone (signed out, the parent or family deleted) or
 * expired. The ID is never sent to the client. Internal to the data-access
 * modules.
 */
export async function resolveSessionById(db: Database, sessionId: string, now: Date = new Date()): Promise<VerifiedSession | null> {
  const [row] = await db
    .select({ parentUserId: authSession.parentUserId })
    .from(authSession)
    .where(and(eq(authSession.id, sessionId), gt(authSession.expiresAt, now)));
  if (!row) return null;
  return verifiedSession(db, sessionId, row.parentUserId);
}

async function verifiedSession(db: Database, sessionId: string, parentUserId: string): Promise<VerifiedSession | null> {
  const session = { session: { id: sessionId }, user: { id: parentUserId } };
  const [row] = await db
    .select({
      id: parentUser.id,
      familyId: parentUser.familyId,
      emailVerified: parentUser.emailVerified,
      grownUpPinHash: parentUser.grownUpPinHash,
    })
    .from(parentUser)
    .where(eq(parentUser.id, session.user.id));
  if (!row || !row.emailVerified) return null;
  const [kid] = await db
    .select({ id: childSession.id, childProfileId: childSession.childProfileId })
    .from(childSession)
    .where(and(eq(childSession.authSessionId, session.session.id), eq(childSession.familyId, row.familyId)));
  // A child acts only while the family has VPC (SS-61). If it was withdrawn
  // while a child was signed in, the device drops back to the picker (still
  // locked), where "I'm a grown-up" is always reachable.
  const childProfileId =
    kid?.childProfileId && (await loadFamilyScope(db, row.familyId)).consents.has("vpc") ? kid.childProfileId : null;
  // The parent approval gate (SS-65): open while this session has an unexpired
  // unlock from the grown-up PIN (grownUpPin.ts). Never while in kid mode.
  const [unlock] =
    row.grownUpPinHash !== null && !kid
      ? await db
          .select({ id: grownUpUnlock.id })
          .from(grownUpUnlock)
          .where(
            and(
              eq(grownUpUnlock.authSessionId, session.session.id),
              eq(grownUpUnlock.parentUserId, row.id),
              eq(grownUpUnlock.familyId, row.familyId),
              gt(grownUpUnlock.expiresAt, new Date()),
            ),
          )
      : [];
  return {
    sessionId: session.session.id,
    parent: { kind: "parent", parentUserId: row.id, familyId: row.familyId, grownUpPinVerified: unlock !== undefined },
    kidMode: kid ? { id: kid.id, childProfileId } : null,
  };
}

/** Where a request's session stands: no parent session, a parent, or kid mode (with or without a child signed in). */
export type KidModeState =
  | { readonly state: "signed_out" }
  | { readonly state: "parent" }
  | { readonly state: "kid_mode"; readonly child: ChildActor | null };

/** Everything a request's session says about who is acting. At most one of `parent` and `child` is set. */
export interface SessionActors {
  /** See `getParentActor`. */
  readonly parent: ParentActor | null;
  /** See `getChildActor`. */
  readonly child: ChildActor | null;
  readonly kidMode: KidModeState;
}

/**
 * The parent actor, the child actor and the kid-mode state of a request, from
 * one verification of its session (SS-236). A screen usually needs more than
 * one of them, in its layout and its page; asking for each on its own repeats
 * every query of the session check.
 */
export async function getSessionActors(auth: ParentAuth, db: Database, headers: Headers): Promise<SessionActors> {
  const session = await resolveSession(auth, db, headers);
  if (!session) return { parent: null, child: null, kidMode: { state: "signed_out" } };
  if (!session.kidMode) return { parent: session.parent, child: null, kidMode: { state: "parent" } };
  const { childProfileId } = session.kidMode;
  const child: ChildActor | null =
    childProfileId === null
      ? null
      : { kind: "child", childProfileId, familyId: session.parent.familyId, parentUserId: session.parent.parentUserId };
  return { parent: null, child, kidMode: { state: "kid_mode", child } };
}

/**
 * The verified parent behind a request, as a policy actor, or null.
 *
 * Null when there is no verified session (see `resolveSession`), and while
 * the session is in kid mode (SS-64): a device handed to a child has no
 * parent actor at all, so parent settings, checkout and sharing are closed on
 * it until the grown-up leaves kid mode with the grown-up PIN (SS-65).
 * `grownUpPinVerified` is true only while this session has an unexpired
 * unlock from the grown-up PIN (`unlockGrownUpGate`).
 */
export async function getParentActor(auth: ParentAuth, db: Database, headers: Headers): Promise<ParentActor | null> {
  return (await getSessionActors(auth, db, headers)).parent;
}

/**
 * The child signed in on this device, as a policy actor, or null (SS-64).
 * A child actor exists only inside a verified parent session in kid mode,
 * for a child of that parent's family. Children have no session, email or
 * password of their own.
 */
export async function getChildActor(auth: ParentAuth, db: Database, headers: Headers): Promise<ChildActor | null> {
  return (await getSessionActors(auth, db, headers)).child;
}

/** Where a request's session stands (SS-64). See `KidModeState`. */
export async function getKidModeState(auth: ParentAuth, db: Database, headers: Headers): Promise<KidModeState> {
  return (await getSessionActors(auth, db, headers)).kidMode;
}

/**
 * Turn kid mode on for this parent session (SS-64). Session bookkeeping, like
 * Better Auth's own sign-in: it needs a verified parent who isn't already in
 * kid mode, and writes only the kid-mode row of the caller's own session, in
 * the caller's own family. No child is signed in yet. Returns false when there
 * is no verified, unlocked parent session.
 *
 * Kid mode ends when the parent signs out (the auth_session row and this row
 * with it) or leaves it with the grown-up PIN (`exitKidMode`), so a child
 * can't turn it off. Starting it closes this session's approval gate.
 */
export async function startKidMode(auth: ParentAuth, db: Database, headers: Headers): Promise<boolean> {
  const session = await resolveSession(auth, db, headers);
  if (!session) return false;
  if (session.kidMode) return true;
  await db.batch([
    db.delete(grownUpUnlock).where(eq(grownUpUnlock.authSessionId, session.sessionId)),
    db
      .insert(childSession)
      .values({ authSessionId: session.sessionId, familyId: session.parent.familyId })
      .onConflictDoNothing({ target: childSession.authSessionId }),
  ]);
  return true;
}

/**
 * Sign the current child out, back to the "who's making a book" picker. Kid
 * mode stays on: the device stays locked to the parent area. Touches only the
 * caller's own session row. Returns false when there was no child to sign out.
 */
export async function endChildSession(auth: ParentAuth, db: Database, headers: Headers): Promise<boolean> {
  const session = await resolveSession(auth, db, headers);
  if (!session?.kidMode?.childProfileId) return false;
  await db
    .update(childSession)
    .set({ childProfileId: null, childSignedInAt: null, updatedAt: new Date() })
    .where(and(eq(childSession.id, session.kidMode.id), isNotNull(childSession.childProfileId)));
  return true;
}
