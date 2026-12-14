import { lte, sql, type SQL } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { authSession, authVerification, childSession, childSignInAttempt, grownUpAttempt, grownUpUnlock, parentUser } from "../../schema";
import { authorize } from "../authorize";
import type { AccessContext } from "../context";
import type { Database } from "../db";
import { grownUpWindowMs } from "../grownUpPin";
import { signInWindowMs } from "../kidMode";

// The nightly sweep of expired sign-in records (SS-115, scope from SS-64 and
// SS-65). Until now they were only pruned on the next sign-in attempt. IDs
// and times only; nothing here identifies a child beyond a profile ID.

/** Rows per DELETE, so one statement never runs long. */
const chunk = 500;
/** Chunks per table per night; anything left waits for the next night. */
const maxChunks = 100;

export interface SessionPurgeResult {
  /** Parent sessions past their expiry (their kid-mode sessions and grown-up unlocks go with them). */
  readonly authSessions: number;
  /** Kid-mode sessions deleted with an expired parent session. */
  readonly childSessions: number;
  /** Email verification tokens past their expiry. */
  readonly verifications: number;
  /** Child PIN attempts older than the 15-minute rate-limit window. */
  readonly childSignInAttempts: number;
  /** Grown-up unlocks past their expiry. */
  readonly grownUpUnlocks: number;
  /** Grown-up PIN and password attempts older than their window. */
  readonly grownUpAttempts: number;
}

async function deleteInChunks(db: Database, table: SQLiteTable, where: SQL): Promise<number> {
  let total = 0;
  for (let i = 0; i < maxChunks; i++) {
    // RETURNING, not D1's `changes`: that also counts rows a cascade deleted.
    const rows = await db.all(sql`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${where} LIMIT ${chunk}) RETURNING rowid`);
    const changes = rows.length;
    total += changes;
    if (changes < chunk) break;
  }
  return total;
}

/**
 * Delete every expired sign-in record. The retention job only
 * (`retention.purgeSessions`). Idempotent; throws on a D1 error, so the sweep
 * alerts.
 */
export async function purgeExpiredSessions(ctx: AccessContext, now: number = Date.now()): Promise<SessionPurgeResult> {
  await authorize(ctx, "retention.purgeSessions", { type: "database" }, { type: "auth_session", id: null });
  const at = new Date(now);
  // Counted first: the cascade from auth_session deletes them without a count.
  const [kids] = await ctx.db
    .select({ n: sql<number>`count(*)` })
    .from(childSession)
    .where(sql`${childSession.authSessionId} IN (SELECT id FROM auth_session WHERE expires_at <= ${now})`);
  const grownUpUnlocks = await deleteInChunks(ctx.db, grownUpUnlock, lte(grownUpUnlock.expiresAt, at));
  // An expiring session is evidence of a sign-in. Keep it in last_signed_in_at
  // before the session goes, so the inactive-account rule never loses it
  // (parents from before that column have no other record).
  await ctx.db
    .update(parentUser)
    .set({
      lastSignedInAt: sql`MAX(COALESCE(${parentUser.lastSignedInAt}, 0),
        (SELECT max(s.created_at) FROM auth_session s WHERE s.parent_user_id = ${parentUser.id} AND s.expires_at <= ${now}))`,
    })
    .where(sql`${parentUser.id} IN (SELECT parent_user_id FROM auth_session WHERE expires_at <= ${now})`);
  const authSessions = await deleteInChunks(ctx.db, authSession, lte(authSession.expiresAt, at));
  const verifications = await deleteInChunks(ctx.db, authVerification, lte(authVerification.expiresAt, at));
  const childSignInAttempts = await deleteInChunks(ctx.db, childSignInAttempt, lte(childSignInAttempt.createdAt, new Date(now - signInWindowMs)));
  const grownUpAttempts = await deleteInChunks(ctx.db, grownUpAttempt, lte(grownUpAttempt.createdAt, new Date(now - grownUpWindowMs)));
  return { authSessions, childSessions: Number(kids?.n ?? 0), verifications, childSignInAttempts, grownUpUnlocks, grownUpAttempts };
}
