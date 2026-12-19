import { staffAuthPeriods, type ChildActor, type ParentActor, type StaffViewMark } from "@storybook-studio/policy";
import { and, count, eq, gt, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { ageBands, childProfile, parentUser, staffAuthSession, staffTwoFactor, staffUser, staffViewPage, staffViewSession } from "../schema";

type AgeBand = (typeof ageBands)[number];
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import type { Database } from "./db";
import { InvalidInputError } from "./errors";
import { loadFamilyScope } from "./loaders";
import { hashEnrollmentToken } from "./staffAuth/accounts";
import { resolveStaffSession } from "./staffAuth/session";
import type { StaffAuth } from "./staffAuth/staffAuth";

// The god view (SS-190): a staff member sees the app as a family's parent,
// or as one of its children, view-only. Decisions (user, 2026-12-19): always
// view-only; parents, plus their children's kid screens; a reason to start;
// start, end and every page viewed recorded; the parent isn't told; a fixed
// banner with Exit; no time limit beyond the staff session.
//
// A view never signs anyone in as the parent or child: the staff member keeps
// their own staff session (cookie on /admin only), and a separate view cookie
// holds a random token whose hash is in `staff_view_session`. The session
// layer turns a live view into the parent or child actor with a `staffView`
// mark, which the policy confines to reading (`staffViewActions`). A view
// works only while the staff session that started it is live. See
// docs/staff-view.md.

/** What a staff member sees after looking a parent up, to choose what to view. */
export interface StaffViewTarget {
  readonly parentUserId: string;
  readonly familyId: string;
  /** False until the parent verified their email: such an account can't be viewed (the parent sees only the sign-in page). */
  readonly emailVerified: boolean;
  /** False while the family has no VPC: the children's kid screens can't be viewed then. */
  readonly hasVpc: boolean;
  readonly children: readonly { readonly childProfileId: string; readonly nickname: string; readonly ageBand: AgeBand }[];
}

/** A live view, as the session layer and the banner use it. */
export interface StaffView {
  readonly viewId: string;
  readonly staffHandle: string;
  readonly startedAt: Date;
  /** The viewed parent, marked; null while viewing a child's kid screens (kid mode has no parent actor). */
  readonly parent: ParentActor | null;
  /** The viewed child, marked; null while viewing as the parent, or while the family has no VPC. */
  readonly child: ChildActor | null;
  /** Whom the view is of: the parent, or a child's kid screens. */
  readonly viewing: "parent" | "child";
  /** The viewed child's nickname, for the banner; null when viewing as the parent. */
  readonly childNickname: string | null;
}

const emailInput = z.string().trim().toLowerCase().email().max(320);
const startInput = z.object({
  parentUserId: z.string().min(1).max(64),
  childProfileId: z.string().min(1).max(64).nullable(),
  reason: z.string().trim().min(10).max(500),
});
/** Paths only: no query string or fragment, no scheme or host, no control characters. */
const pathInput = z
  .string()
  .transform((p) => p.split(/[?#]/, 1)[0] ?? "")
  .pipe(z.string().min(1).max(300).regex(/^\/(?!\/)[\x21-\x7e]*$/));

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * Look up a parent account by its email (the staff member types it), or by
 * its ID (the page that shows the result, so the email stays out of URLs),
 * for a staff member choosing whom to view (`staffView.start`, staff only).
 * An unknown parent is denied like a missing resource. Returns IDs, whether
 * the account can be viewed, and the family's children by nickname and age
 * band only.
 */
export async function findStaffViewTarget(
  ctx: AccessContext,
  query: { readonly email: string } | { readonly parentUserId: string },
): Promise<StaffViewTarget> {
  let where;
  if ("email" in query) {
    const parsed = emailInput.safeParse(query.email);
    if (!parsed.success) throw new InvalidInputError("email");
    where = sql`lower(${parentUser.email}) = ${parsed.data}`;
  } else {
    if (query.parentUserId.length === 0 || query.parentUserId.length > 64) throw new InvalidInputError("parentUserId");
    where = eq(parentUser.id, query.parentUserId);
  }
  const [row] = await ctx.db
    .select({ id: parentUser.id, familyId: parentUser.familyId, emailVerified: parentUser.emailVerified })
    .from(parentUser)
    .where(where);
  if (!row) {
    await authorize(ctx, "staffView.start", null, { type: "parent_user", id: null });
    throw new Error("unreachable");
  }
  const family = await loadFamilyScope(ctx.db, row.familyId);
  await authorize(ctx, "staffView.start", { type: "family", family }, { type: "family", id: row.familyId });
  const children = await ctx.db
    .select({ childProfileId: childProfile.id, nickname: childProfile.nickname, ageBand: childProfile.ageBand })
    .from(childProfile)
    .where(eq(childProfile.familyId, row.familyId))
    .orderBy(childProfile.createdAt);
  return { parentUserId: row.id, familyId: row.familyId, emailVerified: row.emailVerified, hasVpc: family.consents.has("vpc"), children };
}

/**
 * Start a view for the signed-in staff member (`staffView.start`): as the
 * parent, or as one of the family's children (which needs the family's VPC,
 * as the child's own sign-in does). Any other open view of the same staff
 * session ends (`replaced`). Returns the view cookie's token, shown nowhere
 * else and stored only as its SHA-256. Throws AccessDeniedError without a
 * staff session or for an unknown parent, InvalidInputError for a short
 * reason, an unverified parent or a child of another family.
 */
export async function startStaffView(
  auth: StaffAuth,
  db: Database,
  headers: Headers,
  input: { readonly parentUserId: string; readonly childProfileId: string | null; readonly reason: string },
  now: number = Date.now(),
): Promise<{ readonly token: string }> {
  const staff = await resolveStaffSession(auth, db, headers);
  if (!staff) throw new InvalidInputError("staff_session");
  const ctx: AccessContext = { db, actor: staff.view.actor };
  const parsed = startInput.safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path.join(".") || "input"));
  const { parentUserId, childProfileId, reason } = parsed.data;

  const [parent] = await db
    .select({ familyId: parentUser.familyId, emailVerified: parentUser.emailVerified })
    .from(parentUser)
    .where(eq(parentUser.id, parentUserId));
  if (!parent) {
    await authorize(ctx, "staffView.start", null, { type: "parent_user", id: parentUserId });
    throw new Error("unreachable");
  }
  const family = await loadFamilyScope(db, parent.familyId);
  await authorize(ctx, "staffView.start", { type: "family", family }, { type: "family", id: parent.familyId });
  if (!parent.emailVerified) throw new InvalidInputError("parent");
  if (childProfileId !== null) {
    const [kid] = await db
      .select({ id: childProfile.id })
      .from(childProfile)
      .where(and(eq(childProfile.id, childProfileId), eq(childProfile.familyId, parent.familyId)));
    if (!kid) throw new InvalidInputError("child");
    if (!family.consents.has("vpc")) throw new InvalidInputError("child");
  }

  const token = newToken();
  const at = new Date(now);
  await db.batch([
    db
      .update(staffViewSession)
      .set({ endedAt: at, endReason: "replaced", tokenHash: null })
      .where(and(eq(staffViewSession.staffSessionId, staff.sessionId), isNull(staffViewSession.endedAt))),
    db.insert(staffViewSession).values({
      staffUserId: staff.staffUserId,
      staffHandle: staff.view.handle,
      staffSessionId: staff.sessionId,
      familyId: parent.familyId,
      parentUserId,
      childProfileId,
      reason,
      tokenHash: await hashEnrollmentToken(token),
      startedAt: at,
    }),
  ]);
  return { token };
}

/**
 * The live view behind a view cookie's token, or null: no such open view, or
 * its staff session is no longer live (signed out, expired, the account
 * disabled or no longer an enrolled admin; the view is then ended), or the
 * parent or child is gone or has moved family. Session layer: the token
 * itself is the credential, like a session cookie. The actors it returns
 * carry the `staffView` mark, so the policy keeps them to reading.
 */
export async function resolveStaffView(db: Database, token: string, now: number = Date.now()): Promise<StaffView | null> {
  if (token.length === 0 || token.length > 128) return null;
  const tokenHash = await hashEnrollmentToken(token);
  const [view] = await db.select().from(staffViewSession).where(and(eq(staffViewSession.tokenHash, tokenHash), isNull(staffViewSession.endedAt)));
  if (!view) return null;

  const at = new Date(now);
  const [staff] = await db
    .select({ handle: staffUser.handle, role: staffUser.role })
    .from(staffAuthSession)
    .innerJoin(staffUser, eq(staffUser.id, staffAuthSession.staffUserId))
    .innerJoin(staffTwoFactor, and(eq(staffTwoFactor.staffUserId, staffUser.id), eq(staffTwoFactor.verified, true)))
    .where(
      and(
        eq(staffAuthSession.id, view.staffSessionId),
        eq(staffAuthSession.staffUserId, view.staffUserId),
        gt(staffAuthSession.expiresAt, at),
        eq(staffUser.twoFactorEnabled, true),
        isNull(staffUser.disabledAt),
      ),
    );
  if (!staff || staff.role !== "admin" || staff.handle !== view.staffHandle) {
    await endView(db, view.id, "staff_session_ended", at);
    return null;
  }

  const [parent] = await db
    .select({ familyId: parentUser.familyId, emailVerified: parentUser.emailVerified })
    .from(parentUser)
    .where(eq(parentUser.id, view.parentUserId));
  if (!parent || parent.familyId !== view.familyId || !parent.emailVerified) return null;

  const mark: StaffViewMark = { staffId: view.staffHandle, viewId: view.id };
  const base = { viewId: view.id, staffHandle: view.staffHandle, startedAt: view.startedAt };
  if (view.childProfileId === null) {
    return {
      ...base,
      // Never the grown-up PIN: approving, sharing, printing and the rest stay closed (and decide denies them anyway).
      parent: { kind: "parent", parentUserId: view.parentUserId, familyId: view.familyId, grownUpPinVerified: false, staffView: mark },
      child: null,
      viewing: "parent",
      childNickname: null,
    };
  }
  const [kid] = await db
    .select({ nickname: childProfile.nickname })
    .from(childProfile)
    .where(and(eq(childProfile.id, view.childProfileId), eq(childProfile.familyId, view.familyId)));
  if (!kid) return null;
  // As for a child's own sign-in: no child actor while the family has no VPC.
  const hasVpc = (await loadFamilyScope(db, view.familyId)).consents.has("vpc");
  return {
    ...base,
    parent: null,
    child: hasVpc ? { kind: "child", childProfileId: view.childProfileId, familyId: view.familyId, parentUserId: view.parentUserId, staffView: mark } : null,
    viewing: "child",
    childNickname: kid.nickname,
  };
}

async function endView(db: Database, viewId: string, reason: "exit" | "staff_session_ended", at: Date): Promise<boolean> {
  const ended = await db
    .update(staffViewSession)
    .set({ endedAt: at, endReason: reason, tokenHash: null })
    .where(and(eq(staffViewSession.id, viewId), isNull(staffViewSession.endedAt)))
    .returning({ id: staffViewSession.id });
  return ended.length > 0;
}

/**
 * End the view behind a view cookie's token (the banner's Exit). Session
 * layer: only the view that token holds. Returns false when it was already
 * ended or never existed.
 */
export async function endStaffView(db: Database, token: string, now: number = Date.now()): Promise<boolean> {
  if (token.length === 0 || token.length > 128) return false;
  const [view] = await db
    .select({ id: staffViewSession.id })
    .from(staffViewSession)
    .where(and(eq(staffViewSession.tokenHash, await hashEnrollmentToken(token)), isNull(staffViewSession.endedAt)));
  if (!view) return false;
  return endView(db, view.id, "exit", new Date(now));
}

/**
 * Record a page opened during the live view behind a view cookie's token:
 * its path only (any query string or fragment is dropped). Up to
 * `staffViewMaxPages` per view. Returns false when there is no live view or
 * the path isn't a plain app path.
 */
export async function recordStaffViewPage(db: Database, token: string, path: string, now: number = Date.now()): Promise<boolean> {
  const parsed = pathInput.safeParse(path);
  if (!parsed.success) return false;
  const view = await resolveStaffView(db, token, now);
  if (!view) return false;
  const [pages] = await db.select({ n: count() }).from(staffViewPage).where(eq(staffViewPage.viewId, view.viewId));
  if ((pages?.n ?? 0) >= staffAuthPeriods.staffViewMaxPages) return false;
  await db.insert(staffViewPage).values({ viewId: view.viewId, path: parsed.data, viewedAt: new Date(now) });
  return true;
}

/**
 * The nightly part of the staff sweep for the god view trail (internal; run
 * by `purgeStaffAuthRecords` after its own `retention.purgeStaffAuth` check):
 * close views whose staff session is gone or expired, then delete views (and
 * their pages) that ended more than `staffViewTrailDays` ago.
 */
export async function sweepStaffViews(db: Database, now: number): Promise<{ readonly closed: number; readonly deleted: number }> {
  const at = new Date(now);
  const closed = await db
    .update(staffViewSession)
    .set({ endedAt: at, endReason: "staff_session_ended", tokenHash: null })
    .where(
      and(
        isNull(staffViewSession.endedAt),
        sql`NOT EXISTS (SELECT 1 FROM ${staffAuthSession} WHERE ${staffAuthSession.id} = ${staffViewSession.staffSessionId} AND ${staffAuthSession.expiresAt} > ${now})`,
      ),
    )
    .returning({ id: staffViewSession.id });
  const cutoff = new Date(now - staffAuthPeriods.staffViewTrailDays * 86_400_000);
  const deleted = await db.delete(staffViewSession).where(lte(staffViewSession.endedAt, cutoff)).returning({ id: staffViewSession.id });
  return { closed: closed.length, deleted: deleted.length };
}
