import { staffAuthPeriods } from "@storybook-studio/policy";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { staffAuthEvent, type staffAuthEventKinds, type staffSecondFactorMethods } from "../../schema";
import type { Database } from "../db";

// The staff sign-in audit trail (SS-171). Kind, handle and time only: no IP
// address, user agent, typed email, password or code. Also the per-account
// limiter for failed sign-in steps.

export type StaffAuthEventKind = (typeof staffAuthEventKinds)[number];
export type StaffSecondFactorMethod = (typeof staffSecondFactorMethods)[number];

export interface StaffAuthEventInput {
  readonly kind: StaffAuthEventKind;
  readonly staffUserId: string | null;
  readonly staffHandle: string | null;
  readonly method?: StaffSecondFactorMethod;
  readonly byHandle?: string;
}

/** The insert statement for one event, for callers that batch it with their change. */
export function staffAuthEventInsert(db: Database, event: StaffAuthEventInput, now: number = Date.now()) {
  return db.insert(staffAuthEvent).values({
    staffUserId: event.staffUserId,
    staffHandle: event.staffHandle,
    kind: event.kind,
    method: event.method ?? null,
    byHandle: event.byHandle ?? null,
    occurredAt: new Date(now),
  });
}

export async function recordStaffAuthEvent(db: Database, event: StaffAuthEventInput, now: number = Date.now()): Promise<void> {
  await staffAuthEventInsert(db, event, now);
}

const failureKinds: StaffAuthEventKind[] = ["password_failed", "second_factor_failed"];

/** Failed password and second-factor attempts for one account within the lockout window. */
export async function recentStaffFailures(db: Database, staffUserId: string, now: number = Date.now()): Promise<number> {
  const since = new Date(now - staffAuthPeriods.failedAttemptWindowMinutes * 60_000);
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(staffAuthEvent)
    .where(and(eq(staffAuthEvent.staffUserId, staffUserId), inArray(staffAuthEvent.kind, failureKinds), gt(staffAuthEvent.occurredAt, since)));
  return Number(row?.n ?? 0);
}

/** Whether a lockout was already recorded in the current window (one `locked_out` row per window). */
export async function lockoutRecorded(db: Database, staffUserId: string, now: number = Date.now()): Promise<boolean> {
  const since = new Date(now - staffAuthPeriods.failedAttemptWindowMinutes * 60_000);
  const [row] = await db
    .select({ id: staffAuthEvent.id })
    .from(staffAuthEvent)
    .where(and(eq(staffAuthEvent.staffUserId, staffUserId), eq(staffAuthEvent.kind, "locked_out"), gt(staffAuthEvent.occurredAt, since)))
    .limit(1);
  return row !== undefined;
}
