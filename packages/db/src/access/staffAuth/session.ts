import type { AdminActor } from "@storybook-studio/policy";
import { and, eq, gt, isNull } from "drizzle-orm";
import { staffAuthSession, staffTwoFactor, staffUser } from "../../schema";
import type { Database } from "../db";
import type { StaffAuth } from "./staffAuth";

/** The signed-in staff member, for the account page. No secrets. */
export interface StaffSessionView {
  readonly actor: AdminActor;
  readonly handle: string;
  readonly role: "admin";
  readonly expiresAt: Date;
}

/**
 * Resolve the request's staff session (SS-171). Null unless the staff cookie
 * holds a live session in `staff_auth_session` for an account that is an
 * admin, is enrolled (password, TOTP secret and `two_factor_enabled`) and
 * is not disabled. Read-only: staff sessions are never extended.
 *
 * Only the staff instance's cookie and tables are read: a parent session
 * cookie has another name and signing key, so it never resolves here.
 */
export async function getStaffSession(auth: StaffAuth, db: Database, headers: Headers): Promise<StaffSessionView | null> {
  return (await resolveStaffSession(auth, db, headers))?.view ?? null;
}

/**
 * The verified staff session with its row IDs, for the god view (SS-190),
 * which ties a view to the staff session that started it. Internal to the
 * data-access modules: the IDs are never sent to the client.
 */
export async function resolveStaffSession(
  auth: StaffAuth,
  db: Database,
  headers: Headers,
): Promise<{ readonly sessionId: string; readonly staffUserId: string; readonly view: StaffSessionView } | null> {
  const session = await auth.api.getSession({ headers, query: { disableRefresh: true } });
  if (!session) return null;
  const now = new Date();
  const [row] = await db
    .select({ handle: staffUser.handle, role: staffUser.role, expiresAt: staffAuthSession.expiresAt, twoFactorId: staffTwoFactor.id })
    .from(staffAuthSession)
    .innerJoin(staffUser, eq(staffUser.id, staffAuthSession.staffUserId))
    .innerJoin(staffTwoFactor, and(eq(staffTwoFactor.staffUserId, staffUser.id), eq(staffTwoFactor.verified, true)))
    .where(
      and(
        eq(staffAuthSession.id, session.session.id),
        eq(staffAuthSession.staffUserId, session.user.id),
        gt(staffAuthSession.expiresAt, now),
        eq(staffUser.twoFactorEnabled, true),
        isNull(staffUser.disabledAt),
      ),
    );
  if (!row || row.role !== "admin") return null;
  return {
    sessionId: session.session.id,
    staffUserId: session.user.id,
    view: { actor: { kind: "admin", staffId: row.handle }, handle: row.handle, role: row.role, expiresAt: row.expiresAt },
  };
}

/**
 * The verified staff member behind a request, as a policy actor, or null.
 * `staffId` is the staff handle: the pseudonymous ID staff tools record (for
 * example `legal_hold.set_by`), the same one the legal-hold CLI uses.
 */
export async function getStaffActor(auth: StaffAuth, db: Database, headers: Headers): Promise<AdminActor | null> {
  return (await getStaffSession(auth, db, headers))?.actor ?? null;
}
