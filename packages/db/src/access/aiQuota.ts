import { and, eq, lt, sql } from "drizzle-orm";
import { aiQuotaWindow, voiceQuotaWindow } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import type { Database } from "./db";
import { InvalidInputError } from "./errors";
import { loadPageResource } from "./loaders";

// Per-family and per-child AI rate limits (SS-34), counted in D1: fixed
// one-minute windows, one row per scope, subject and window. The AI client
// (packages/ai) calls `consumeAiQuota` before every provider call, through
// the boundary's limiter; any error there refuses the call (fail closed).
//
// Interim product limits; tune them with real use. Each AI feature costs a
// number of units (packages/ai features.ts: Magic Polish 5, read-aloud 2,
// the rest 1). AI Gateway's own gateway-wide limit is the backstop.

export const aiQuotaWindowMs = 60_000;

export const aiQuotaLimits = { family: 60, child: 20 } as const;

export interface AiQuotaResult {
  readonly allowed: boolean;
}

/** The start of the fixed window `now` falls in. */
export function aiQuotaWindowStart(now: Date): Date {
  return new Date(Math.floor(now.getTime() / aiQuotaWindowMs) * aiQuotaWindowMs);
}

/**
 * Use `units` of AI quota for one AI call on `pageId`: the page's family's
 * window and, when the actor is a child, that child's own window. Allowed
 * only if both fit under their limits. Each window is one atomic upsert that
 * adds the units only while the total stays within the limit; if one scope
 * is over, the units added to the other are given back, so a refused call
 * costs nothing.
 *
 * Authorized as `aiQuota.consume` on the page: whoever may change the page,
 * with VPC and the family's `ai_features` consent.
 */
export async function consumeAiQuota(
  ctx: AccessContext,
  input: { readonly pageId: string; readonly units: number },
  now: Date = new Date(),
): Promise<AiQuotaResult> {
  if (!Number.isInteger(input.units) || input.units < 1 || input.units > aiQuotaLimits.child) throw new InvalidInputError("units");
  const resource = await loadPageResource(ctx.db, input.pageId);
  await authorize(ctx, "aiQuota.consume", resource, { type: "page", id: input.pageId });
  if (resource === null) return { allowed: false }; // unreachable: authorize throws on null

  const childProfileId = ctx.actor.kind === "child" ? ctx.actor.childProfileId : null;
  return takeAiQuota(ctx.db, resource.book.family.familyId, childProfileId, input.units, now);
}

/**
 * Take `units` from the family's window and, for a child's call, the child's
 * own. Internal: callers authorize first. `consumeAiQuota` uses the session's
 * child; the Magic Polish job (SS-83) the request's child.
 */
export async function takeAiQuota(db: Database, familyId: string, childProfileId: string | null, units: number, now: Date): Promise<AiQuotaResult> {
  if (!Number.isInteger(units) || units < 1 || units > aiQuotaLimits.child) throw new InvalidInputError("units");
  const windowStart = aiQuotaWindowStart(now);

  const take = (scope: "family" | "child", subjectId: string, limit: number) =>
    db
      .insert(aiQuotaWindow)
      .values({ familyId, childProfileId: scope === "child" ? subjectId : null, scope, subjectId, windowStart, units: units })
      .onConflictDoUpdate({
        target: [aiQuotaWindow.scope, aiQuotaWindow.subjectId, aiQuotaWindow.windowStart],
        set: { units: sql`${aiQuotaWindow.units} + ${units}` },
        setWhere: sql`${aiQuotaWindow.units} + ${units} <= ${limit}`,
      })
      .returning({ units: aiQuotaWindow.units });

  const giveBack = (scope: "family" | "child", subjectId: string) =>
    db
      .update(aiQuotaWindow)
      .set({ units: sql`max(${aiQuotaWindow.units} - ${units}, 0)` })
      .where(and(eq(aiQuotaWindow.scope, scope), eq(aiQuotaWindow.subjectId, subjectId), eq(aiQuotaWindow.windowStart, windowStart)));

  if (childProfileId === null) {
    const [familyRows] = await db.batch([take("family", familyId, aiQuotaLimits.family)]);
    return { allowed: familyRows.length > 0 };
  }

  const [familyRows, childRows] = await db.batch([
    take("family", familyId, aiQuotaLimits.family),
    take("child", childProfileId, aiQuotaLimits.child),
  ]);
  const familyOk = familyRows.length > 0;
  const childOk = childRows.length > 0;
  if (familyOk && childOk) return { allowed: true };
  if (familyOk) await giveBack("family", familyId);
  if (childOk) await giveBack("child", childProfileId);
  return { allowed: false };
}

/**
 * The nightly retention rule for AI rate-limit windows (SS-34), and voice
 * typing's (SS-72): delete every
 * window that has ended. The sweep runs once a night, so no window outlives
 * the next sweep (the `ai_rate_limits` row in packages/policy retention.ts).
 * Only the retention job may run it (`aiQuota.purgeExpired`). Returns the
 * number of windows deleted.
 */
export async function purgeExpiredAiQuota(ctx: AccessContext, now: Date = new Date()): Promise<number> {
  await authorize(ctx, "aiQuota.purgeExpired", { type: "database" }, { type: "ai_quota_window", id: null });
  // A window that started before the current one has ended.
  const cutoff = aiQuotaWindowStart(now);
  const [deleted, voice] = await ctx.db.batch([
    ctx.db.delete(aiQuotaWindow).where(lt(aiQuotaWindow.windowStart, cutoff)).returning({ id: aiQuotaWindow.id }),
    // SS-72: voice typing's windows, the same rule.
    ctx.db.delete(voiceQuotaWindow).where(lt(voiceQuotaWindow.windowStart, cutoff)).returning({ id: voiceQuotaWindow.id }),
  ]);
  return deleted.length + voice.length;
}
