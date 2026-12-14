import {
  daysToMs,
  legalHoldMaximumDays,
  legalHoldReasonCodes,
  legalHoldRecordDays,
  legalHoldStaffClearReasons,
  legalHoldTerms,
  type LegalHoldReasonCode,
  type LegalHoldStaffClearReason,
} from "@storybook-studio/policy";
import { and, asc, desc, eq, isNull, lte, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { family, legalHold, legalHoldEvent } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import type { Database } from "./db";
import { InvalidInputError } from "./errors";
import { loadFamilyScope } from "./loaders";
import { nightlyLimit, retentionJobActorId } from "./retention/shared";

// Legal holds (SS-167). Staff put a family on hold for a reason code with an
// expiry, extend it, or end it early; the nightly retention sweep ends
// expired holds, and every deletion rule resumes the same night (they all
// check `family.legal_hold`, SS-66). Each change is one D1 batch: the hold
// row, its audit event (legal_hold_event: who, the code, the expiry and the
// state before; never free text) and the family's flag, recomputed from the
// active holds. Nothing here is ever shown to the family: a parent whose
// deletion is paused sees only a generic message (DeletionOnHoldError).
//
// Staff have no sign-in yet (SS-110 builds the admin queue), so these run
// only from the staff CLI (packages/db/scripts/legal-hold.ts, docs/legal-hold.md)
// with an admin actor; the retention job calls the expiry and purge.

export const legalHoldReasonCode = z.enum(legalHoldReasonCodes);
export const legalHoldStaffClearReason = z.enum(legalHoldStaffClearReasons);
const familyIdInput = z.string().trim().min(1).max(64);

/** What staff give to set or extend a hold. Validated here as well as at the CLI. */
export const legalHoldSetInput = z.strictObject({
  familyId: familyIdInput,
  reasonCode: legalHoldReasonCode,
  /** The expiry. Omitted: the reason code's default (`legalHoldTerms`). */
  expiresAt: z.date().optional(),
});

/** What staff give to end a hold early. */
export const legalHoldClearInput = z.strictObject({
  familyId: familyIdInput,
  reasonCode: legalHoldReasonCode,
  clearReason: legalHoldStaffClearReason,
});

export type LegalHoldSetInput = z.input<typeof legalHoldSetInput>;
export type LegalHoldClearInput = z.input<typeof legalHoldClearInput>;

/**
 * A hold change refused for a reason staff can fix. Safe to show to staff;
 * never shown to a family.
 * - `expiry_too_soon`: before the code's legal minimum, or not later than the hold's current expiry (shorten by clearing).
 * - `expiry_too_far`: more than `legalHoldMaximumDays` away.
 * - `not_held`: no active hold with that code.
 * - `too_early`: the code's legal minimum hasn't passed, and the clear reason isn't one that ends it early.
 * - `conflict`: the hold changed while this ran; read it again and retry.
 */
export class LegalHoldRefusedError extends Error {
  override readonly name = "LegalHoldRefusedError";
  constructor(readonly reason: "expiry_too_soon" | "expiry_too_far" | "not_held" | "too_early" | "conflict") {
    super(`Legal hold change refused: ${reason}`);
  }
}

/** An active hold, as staff see it. */
export interface LegalHoldView {
  readonly id: string;
  readonly familyId: string;
  readonly reasonCode: LegalHoldReasonCode;
  readonly setBy: string;
  readonly setAt: Date;
  readonly expiresAt: Date;
}

/** One entry of a hold's audit trail. */
export interface LegalHoldEventView {
  readonly id: string;
  readonly legalHoldId: string;
  readonly occurredAt: Date;
  readonly kind: "set" | "extended" | "cleared" | "expired";
  readonly actorType: "staff" | "system";
  readonly actorId: string;
  readonly reasonCode: LegalHoldReasonCode;
  readonly expiresAt: Date;
  readonly previousExpiresAt: Date | null;
  readonly familyHeldBefore: boolean;
  readonly familyHeldAfter: boolean;
  readonly clearReason: string | null;
}

export interface FamilyLegalHolds {
  readonly familyId: string;
  /** The family's flag: every deletion of its data is paused. */
  readonly held: boolean;
  readonly active: readonly LegalHoldView[];
  /** The audit trail, newest first. */
  readonly history: readonly LegalHoldEventView[];
}

export interface LegalHoldChange {
  readonly hold: LegalHoldView;
  readonly kind: "set" | "extended" | "cleared";
  readonly event: LegalHoldEventView;
}

function staffIdOf(ctx: AccessContext): string {
  if (ctx.actor.kind !== "admin") throw new Error("authorize() lets only staff change a hold");
  return ctx.actor.staffId;
}

async function familyExists(db: Database, familyId: string): Promise<boolean> {
  const [row] = await db.select({ id: family.id }).from(family).where(eq(family.id, familyId));
  return row !== undefined;
}

/** Load the family for the policy (null if there is none, so authorize logs not_found) and authorize. */
async function authorizeOnFamily(
  ctx: AccessContext,
  action: "legalHold.read" | "legalHold.set" | "legalHold.clear" | "legalHold.expire",
  familyId: string,
): Promise<void> {
  const resource = (await familyExists(ctx.db, familyId)) ? ({ type: "family", family: await loadFamilyScope(ctx.db, familyId) } as const) : null;
  await authorize(ctx, action, resource, { type: "family", id: familyId });
}

const holdColumns = {
  id: legalHold.id,
  familyId: legalHold.familyId,
  reasonCode: legalHold.reasonCode,
  setBy: legalHold.setBy,
  setAt: legalHold.setAt,
  expiresAt: legalHold.expiresAt,
};

function holdView(row: { id: string; familyId: string | null; reasonCode: LegalHoldReasonCode; setBy: string; setAt: Date; expiresAt: Date }): LegalHoldView {
  return { ...row, familyId: row.familyId ?? "" };
}

async function activeHolds(db: Database, familyId: string) {
  return db
    .select(holdColumns)
    .from(legalHold)
    .where(and(eq(legalHold.familyId, familyId), isNull(legalHold.clearedAt)))
    .orderBy(asc(legalHold.expiresAt));
}

async function readEvent(db: Database, eventId: string): Promise<LegalHoldEventView | undefined> {
  const [row] = await db.select().from(legalHoldEvent).where(eq(legalHoldEvent.id, eventId));
  return row ? eventView(row) : undefined;
}

/** An event row as staff see it (without the family ID, which the caller already has). */
function eventView(row: typeof legalHoldEvent.$inferSelect): LegalHoldEventView {
  return {
    id: row.id,
    legalHoldId: row.legalHoldId,
    occurredAt: row.occurredAt,
    kind: row.kind,
    actorType: row.actorType,
    actorId: row.actorId,
    reasonCode: row.reasonCode,
    expiresAt: row.expiresAt,
    previousExpiresAt: row.previousExpiresAt,
    familyHeldBefore: row.familyHeldBefore,
    familyHeldAfter: row.familyHeldAfter,
    clearReason: row.clearReason,
  };
}

/** SQL: the family has an active hold other than `exceptHoldId` (expiring after `now`, when given). */
function otherActiveHold(familyId: string, exceptHoldId: string, now?: number): SQL {
  const live = now === undefined ? sql`` : sql` AND expires_at > ${now}`;
  return sql`EXISTS (SELECT 1 FROM legal_hold WHERE family_id = ${familyId} AND cleared_at IS NULL AND id <> ${exceptHoldId}${live})`;
}

/** The family's flag, recomputed from its active holds. Last in every batch. */
function refreshFamilyFlag(db: Database, familyId: string, now: number) {
  return db
    .update(family)
    .set({
      legalHold: sql`EXISTS (SELECT 1 FROM legal_hold WHERE family_id = ${familyId} AND cleared_at IS NULL)`,
      updatedAt: new Date(now),
    })
    .where(eq(family.id, familyId));
}

interface EventValues {
  readonly id: string;
  readonly holdId: string;
  readonly familyId: string;
  readonly now: number;
  readonly kind: "set" | "extended" | "cleared" | "expired";
  readonly actorType: "staff" | "system";
  readonly actorId: string;
  readonly reasonCode: LegalHoldReasonCode;
  readonly expiresAt: number;
  readonly previousExpiresAt: number | null;
  readonly heldAfter: SQL;
  readonly clearReason: string | null;
  /** SQL that must hold when the batch runs, or no event is written (and the caller reports a conflict). */
  readonly guard: SQL;
}

/**
 * The audit event. It goes before the family's flag is refreshed in the same
 * batch (and, except for a new hold, before the hold row changes), so
 * `family_held_before` reads the state before. insert().select() lists the
 * columns in schema order (schema/legalHold.ts).
 */
function eventStatement(db: Database, e: EventValues) {
  return db.insert(legalHoldEvent).select(sql`
    SELECT ${e.id}, ${e.holdId}, ${e.familyId}, ${e.now}, ${e.kind}, ${e.actorType}, ${e.actorId}, ${e.reasonCode}, ${e.expiresAt},
      ${e.previousExpiresAt}, COALESCE((SELECT legal_hold FROM family WHERE id = ${e.familyId}), 0), ${e.heldAfter}, ${e.clearReason}
    WHERE ${e.guard}`);
}

/**
 * Put a family on legal hold for a reason code, or extend its active hold
 * with that code (SS-167). Staff only (`legalHold.set`). The expiry defaults
 * to the code's period (`legalHoldTerms`); it may not come before the code's
 * legal minimum, be more than `legalHoldMaximumDays` away, or, for an
 * extension, come before the current expiry (to shorten a hold, clear it).
 * Writes the hold, its audit event and the family's flag in one batch.
 */
export async function setLegalHold(ctx: AccessContext, input: LegalHoldSetInput, now: number = Date.now()): Promise<LegalHoldChange> {
  const parsed = legalHoldSetInput.safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { familyId, reasonCode } = parsed.data;
  await authorizeOnFamily(ctx, "legalHold.set", familyId);
  const staffId = staffIdOf(ctx);

  const terms = legalHoldTerms[reasonCode];
  const expiresAt = parsed.data.expiresAt?.getTime() ?? now + daysToMs(terms.defaultDays);
  if (!Number.isFinite(expiresAt)) throw new InvalidInputError("expiresAt");
  if (expiresAt > now + daysToMs(legalHoldMaximumDays)) throw new LegalHoldRefusedError("expiry_too_far");

  const existing = (await activeHolds(ctx.db, familyId)).find((h) => h.reasonCode === reasonCode);
  const eventId = crypto.randomUUID();
  if (existing) {
    // An extension: only later. The legal minimum ran from when it was set.
    // An expired hold the sweep hasn't ended yet is still active: extending it
    // to another past date would leave it due for expiry tonight.
    if (expiresAt <= existing.expiresAt.getTime() || expiresAt <= now) throw new LegalHoldRefusedError("expiry_too_soon");
    const previous = existing.expiresAt.getTime();
    await ctx.db.batch([
      eventStatement(ctx.db, {
        id: eventId,
        holdId: existing.id,
        familyId,
        now,
        kind: "extended",
        actorType: "staff",
        actorId: staffId,
        reasonCode,
        expiresAt,
        previousExpiresAt: previous,
        heldAfter: sql`1`,
        clearReason: null,
        guard: sql`EXISTS (SELECT 1 FROM legal_hold WHERE id = ${existing.id} AND cleared_at IS NULL AND expires_at = ${previous})`,
      }),
      ctx.db
        .update(legalHold)
        .set({ expiresAt: new Date(expiresAt) })
        .where(and(eq(legalHold.id, existing.id), isNull(legalHold.clearedAt), eq(legalHold.expiresAt, existing.expiresAt))),
      refreshFamilyFlag(ctx.db, familyId, now),
    ]);
    return finish(ctx.db, existing.id, eventId, "extended");
  }

  if (expiresAt < now + daysToMs(terms.minimumDays)) throw new LegalHoldRefusedError("expiry_too_soon");
  const holdId = crypto.randomUUID();
  try {
    // The hold row first (the event's foreign key needs it); the flag, read
    // by the event as the state before, is refreshed last.
    await ctx.db.batch([
      ctx.db.insert(legalHold).values({ id: holdId, familyId, reasonCode, setBy: staffId, setAt: new Date(now), expiresAt: new Date(expiresAt) }),
      eventStatement(ctx.db, {
        id: eventId,
        holdId,
        familyId,
        now,
        kind: "set",
        actorType: "staff",
        actorId: staffId,
        reasonCode,
        expiresAt,
        previousExpiresAt: null,
        heldAfter: sql`1`,
        clearReason: null,
        guard: sql`EXISTS (SELECT 1 FROM legal_hold WHERE id = ${holdId})`,
      }),
      refreshFamilyFlag(ctx.db, familyId, now),
    ]);
  } catch (error) {
    // The unique index: another hold with this code was set at the same moment.
    if (await activeHoldWithCode(ctx.db, familyId, reasonCode, holdId)) throw new LegalHoldRefusedError("conflict");
    throw error;
  }
  return finish(ctx.db, holdId, eventId, "set");
}

async function activeHoldWithCode(db: Database, familyId: string, reasonCode: LegalHoldReasonCode, notId: string): Promise<boolean> {
  const rows = await activeHolds(db, familyId);
  return rows.some((h) => h.reasonCode === reasonCode && h.id !== notId);
}

async function finish(db: Database, holdId: string, eventId: string, kind: "set" | "extended" | "cleared"): Promise<LegalHoldChange> {
  const event = await readEvent(db, eventId);
  const [hold] = await db.select(holdColumns).from(legalHold).where(eq(legalHold.id, holdId));
  if (!event || !hold) throw new LegalHoldRefusedError("conflict");
  return { hold: holdView(hold), kind, event };
}

/**
 * End a family's active hold with a reason code before it expires (SS-167).
 * Staff only (`legalHold.clear`). Before the code's legal minimum has passed
 * (1 year for an NCMEC report), only a clear reason the code allows ends it
 * (`earlyClearReasons`: for an NCMEC report, only `set_in_error`). The
 * family's flag goes off only if no other hold is active; the deletions it
 * paused then resume at the next nightly sweep.
 */
export async function clearLegalHold(ctx: AccessContext, input: LegalHoldClearInput, now: number = Date.now()): Promise<LegalHoldChange> {
  const parsed = legalHoldClearInput.safeParse(input);
  if (!parsed.success) throw new InvalidInputError(String(parsed.error.issues[0]?.path[0] ?? "input"));
  const { familyId, reasonCode, clearReason } = parsed.data;
  await authorizeOnFamily(ctx, "legalHold.clear", familyId);
  const staffId = staffIdOf(ctx);

  const hold = (await activeHolds(ctx.db, familyId)).find((h) => h.reasonCode === reasonCode);
  if (!hold) throw new LegalHoldRefusedError("not_held");
  const terms = legalHoldTerms[reasonCode];
  const minimumEnds = hold.setAt.getTime() + daysToMs(terms.minimumDays);
  if (now < minimumEnds && !terms.earlyClearReasons.includes(clearReason as LegalHoldStaffClearReason)) {
    throw new LegalHoldRefusedError("too_early");
  }

  const eventId = crypto.randomUUID();
  await ctx.db.batch([
    eventStatement(ctx.db, {
      id: eventId,
      holdId: hold.id,
      familyId,
      now,
      kind: "cleared",
      actorType: "staff",
      actorId: staffId,
      reasonCode,
      expiresAt: hold.expiresAt.getTime(),
      previousExpiresAt: null,
      heldAfter: otherActiveHold(familyId, hold.id),
      clearReason,
      // Only the hold as read: if another staff member extended it meanwhile, nothing is
      // written and staff get `conflict`, so they reread before clearing.
      guard: sql`EXISTS (SELECT 1 FROM legal_hold WHERE id = ${hold.id} AND cleared_at IS NULL AND expires_at = ${hold.expiresAt.getTime()})`,
    }),
    ctx.db
      .update(legalHold)
      .set({ clearedAt: new Date(now), clearedBy: staffId, clearReason })
      .where(and(eq(legalHold.id, hold.id), isNull(legalHold.clearedAt), eq(legalHold.expiresAt, hold.expiresAt))),
    refreshFamilyFlag(ctx.db, familyId, now),
  ]);
  return finish(ctx.db, hold.id, eventId, "cleared");
}

/** A family's holds and their audit trail (SS-167). Staff only (`legalHold.read`). */
export async function getFamilyLegalHolds(ctx: AccessContext, familyId: string): Promise<FamilyLegalHolds> {
  const id = familyIdInput.safeParse(familyId);
  if (!id.success) throw new InvalidInputError("familyId");
  await authorizeOnFamily(ctx, "legalHold.read", id.data);
  const [flag] = await ctx.db.select({ held: family.legalHold }).from(family).where(eq(family.id, id.data));
  const active = (await activeHolds(ctx.db, id.data)).map(holdView);
  const events = await ctx.db
    .select()
    .from(legalHoldEvent)
    .where(eq(legalHoldEvent.familyId, id.data))
    .orderBy(desc(legalHoldEvent.occurredAt), desc(sql`rowid`));
  return { familyId: id.data, held: flag?.held === true, active, history: events.map(eventView) };
}

/** Every active hold, soonest expiry first, to review what is about to end (SS-167). Staff only (`legalHold.list`). */
export async function listActiveLegalHolds(ctx: AccessContext): Promise<readonly LegalHoldView[]> {
  await authorize(ctx, "legalHold.list", { type: "staffQueue" }, { type: "legal_hold", id: null });
  const rows = await ctx.db.select(holdColumns).from(legalHold).where(isNull(legalHold.clearedAt)).orderBy(asc(legalHold.expiresAt)).limit(1000);
  return rows.map(holdView);
}

export interface LegalHoldExpiryResult {
  /** Holds that expired tonight. */
  readonly expired: number;
  /** Families whose last hold expired: their paused deletions resume. */
  readonly released: number;
  /** Families still held by another hold. */
  readonly stillHeld: number;
}

/**
 * End every hold whose expiry has passed (SS-167). The retention job only
 * (`legalHold.expire`, per family). Each family is one batch: an `expired`
 * event per hold, the holds, and the flag. Runs first in the nightly sweep,
 * so the deletions a hold paused resume the same night. Throws on a D1
 * error, so the sweep fails, retries and alerts.
 */
export async function expireLegalHolds(ctx: AccessContext, now: number = Date.now()): Promise<LegalHoldExpiryResult> {
  const due = and(isNull(legalHold.clearedAt), lte(legalHold.expiresAt, new Date(now)));
  const families = await ctx.db
    .selectDistinct({ familyId: legalHold.familyId })
    .from(legalHold)
    .where(and(due, sql`${legalHold.familyId} IS NOT NULL`))
    .limit(nightlyLimit);
  let expired = 0;
  let released = 0;
  let stillHeld = 0;
  for (const row of families) {
    const familyId = row.familyId;
    if (familyId === null) continue;
    await authorizeOnFamily(ctx, "legalHold.expire", familyId);
    const holds = await ctx.db.select(holdColumns).from(legalHold).where(and(eq(legalHold.familyId, familyId), due));
    const eventIds: string[] = [];
    const statements = holds.flatMap((hold) => {
      const eventId = crypto.randomUUID();
      eventIds.push(eventId);
      const stillDue = sql`EXISTS (SELECT 1 FROM legal_hold WHERE id = ${hold.id} AND cleared_at IS NULL AND expires_at <= ${now})`;
      return [
        eventStatement(ctx.db, {
          id: eventId,
          holdId: hold.id,
          familyId,
          now,
          kind: "expired",
          actorType: "system",
          actorId: retentionJobActorId,
          reasonCode: hold.reasonCode,
          expiresAt: hold.expiresAt.getTime(),
          previousExpiresAt: null,
          heldAfter: otherActiveHold(familyId, hold.id, now),
          clearReason: "expired",
          guard: stillDue,
        }),
        ctx.db
          .update(legalHold)
          .set({ clearedAt: new Date(now), clearedBy: retentionJobActorId, clearReason: "expired" })
          .where(and(eq(legalHold.id, hold.id), isNull(legalHold.clearedAt), lte(legalHold.expiresAt, new Date(now)))),
      ];
    });
    if (statements.length === 0) continue;
    const [first, ...rest] = statements;
    if (!first) continue;
    await ctx.db.batch([first, ...rest, refreshFamilyFlag(ctx.db, familyId, now)]);
    for (const eventId of eventIds) if (await readEvent(ctx.db, eventId)) expired += 1;
    const [flag] = await ctx.db.select({ held: family.legalHold }).from(family).where(eq(family.id, familyId));
    if (flag?.held) stillHeld += 1;
    else released += 1;
  }
  return { expired, released, stillHeld };
}

/**
 * Delete the records of holds that ended over `legalHoldRecordDays` ago (3
 * years), with their audit events (cascade). The retention job only
 * (`legalHold.purgeRecords`). A hold whose family row is gone can't stay
 * active: once past its expiry it is ended here (no family, so no flag).
 */
export async function purgeLegalHoldRecords(ctx: AccessContext, now: number = Date.now()): Promise<number> {
  await authorize(ctx, "legalHold.purgeRecords", { type: "database" }, { type: "legal_hold", id: null });
  await ctx.db
    .update(legalHold)
    .set({ clearedAt: new Date(now), clearedBy: retentionJobActorId, clearReason: "expired" })
    .where(and(isNull(legalHold.familyId), isNull(legalHold.clearedAt), lte(legalHold.expiresAt, new Date(now))));
  const removed = await ctx.db
    .delete(legalHold)
    .where(lte(legalHold.clearedAt, new Date(now - daysToMs(legalHoldRecordDays))))
    .returning({ id: legalHold.id });
  return removed.length;
}
