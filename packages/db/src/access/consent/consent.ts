import { consentPurposes, type ConsentPurpose } from "@storybook-studio/policy";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { auditLog, consentRecord } from "../../schema";
import { authorize } from "../authorize";
import type { AccessContext } from "../context";
import { InvalidInputError } from "../errors";
import { loadFamilyScope } from "../loaders";
import { ConsentVerificationError } from "./errors";
import type { ConsentMethod, VpcVerifier } from "./verifier";
import { cancelWithdrawalDeletion, scheduledDeletionFor, scheduleWithdrawalDeletion } from "../withdrawal";
import { conditionalConsentWrite, isGranted, lastGrantedNotice } from "./writes";

// Verifiable parental consent (SS-61). Consent rows are append-only (one
// purpose per row, never updated); each grant or revocation also writes an
// audit_log row in the same batch. The policy reads the latest row per
// purpose (loaders.ts), so a revocation takes effect on the next request.

/** The family's current VPC grant, as the parent sees it. */
export interface ParentalConsentView {
  readonly method: ConsentMethod;
  readonly noticeVersion: string;
  readonly recordedAt: Date;
}

export interface ConsentStatus {
  /** The current VPC grant, or null if there is none (never given, or revoked). */
  readonly vpc: ParentalConsentView | null;
  /** Every purpose currently granted family-wide, `vpc` included. */
  readonly granted: readonly ConsentPurpose[];
  /**
   * When the family's child data will be deleted after a withdrawal (SS-66),
   * or null if no deletion is scheduled. Giving consent again cancels it.
   */
  readonly pendingDeletion: Date | null;
}

/** One consent row, for the parent's consent record. IDs and choices only. */
export interface ConsentHistoryEntry {
  readonly id: string;
  readonly purpose: ConsentPurpose;
  readonly action: "granted" | "revoked";
  readonly method: ConsentMethod | null;
  readonly noticeVersion: string;
  readonly recordedAt: Date;
}

/** Notice versions are short labels such as `direct-notice-2026-12-draft`. */
export const noticeVersionPattern = /^[a-z0-9][a-z0-9.-]{0,63}$/;

export function familyTarget(familyId: string) {
  return { type: "family", id: familyId } as const;
}

export async function currentStatus(ctx: AccessContext, familyId: string): Promise<ConsentStatus> {
  const scope = await loadFamilyScope(ctx.db, familyId);
  const pendingDeletion = await scheduledDeletionFor(ctx.db, familyId);
  if (!scope.consents.has("vpc")) return { vpc: null, granted: [...scope.consents], pendingDeletion };
  const [grant] = await ctx.db
    .select({ method: consentRecord.method, noticeVersion: consentRecord.noticeVersion, recordedAt: consentRecord.recordedAt })
    .from(consentRecord)
    .where(
      and(
        eq(consentRecord.familyId, familyId),
        isNull(consentRecord.childProfileId),
        eq(consentRecord.purpose, "vpc"),
        eq(consentRecord.action, "granted"),
      ),
    )
    .orderBy(desc(consentRecord.recordedAt), desc(sql`rowid`))
    .limit(1);
  // The CHECK constraint guarantees a VPC grant has a method.
  if (!grant || grant.method === null) return { vpc: null, granted: [...scope.consents].filter((p) => p !== "vpc"), pendingDeletion };
  return {
    vpc: { method: grant.method, noticeVersion: grant.noticeVersion, recordedAt: grant.recordedAt },
    granted: [...scope.consents],
    pendingDeletion,
  };
}

/** The family's current consents. Parents of the family only. */
export async function getConsentStatus(ctx: AccessContext, familyId: string): Promise<ConsentStatus> {
  const family = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "consent.read", { type: "family", family }, familyTarget(familyId));
  return currentStatus(ctx, familyId);
}

/** Every consent grant and revocation for the family, newest first. Parents of the family only. */
export async function listConsentHistory(ctx: AccessContext, familyId: string): Promise<ConsentHistoryEntry[]> {
  const family = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "consent.read", { type: "family", family }, familyTarget(familyId));
  return ctx.db
    .select({
      id: consentRecord.id,
      purpose: consentRecord.purpose,
      action: consentRecord.action,
      method: consentRecord.method,
      noticeVersion: consentRecord.noticeVersion,
      recordedAt: consentRecord.recordedAt,
    })
    .from(consentRecord)
    .where(and(eq(consentRecord.familyId, familyId), isNull(consentRecord.childProfileId)))
    .orderBy(desc(consentRecord.recordedAt), desc(sql`rowid`));
}

export interface ParentalConsentInput {
  /** The configured VPC method. Its `method` is what gets recorded. */
  readonly verifier: VpcVerifier;
  /** The raw verification form submission, checked by the verifier. */
  readonly submission: unknown;
  /** The version of the direct notice the parent was shown, checked by the caller against the current one. */
  readonly noticeVersion: string;
}

function auditRow(
  ctx: AccessContext,
  familyId: string,
  row: { id: string; purpose: ConsentPurpose; method: ConsentMethod | null; noticeVersion: string },
  action: "consent.granted" | "consent.revoked",
) {
  // consent.record is parent-only, so the actor here is always the family's parent.
  const actorId = ctx.actor.kind === "parent" ? ctx.actor.parentUserId : null;
  return ctx.db.insert(auditLog).values({
    familyId,
    actorType: "parent",
    actorId,
    action,
    resourceType: "consent_record",
    resourceId: row.id,
    metadata: { purpose: row.purpose, method: row.method, noticeVersion: row.noticeVersion },
  });
}

/**
 * Record verifiable parental consent for the signed-in parent's family, after
 * the configured verifier confirms the parent. Writes the consent row and its
 * audit row together. If the family already has VPC under the same notice
 * version, nothing new is written.
 *
 * Throws AccessDeniedError (not this family's parent), InvalidInputError
 * (bad notice version) or ConsentVerificationError (the check failed).
 */
export async function recordParentalConsent(
  ctx: AccessContext,
  familyId: string,
  input: ParentalConsentInput,
): Promise<ConsentStatus> {
  const family = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "consent.record", { type: "family", family }, familyTarget(familyId));
  if (ctx.actor.kind !== "parent") throw new Error("consent.record allowed a non-parent");
  if (!noticeVersionPattern.test(input.noticeVersion)) throw new InvalidInputError("noticeVersion");

  const existing = await currentStatus(ctx, familyId);
  if (existing.vpc !== null && existing.vpc.noticeVersion === input.noticeVersion) return existing;

  const result = await input.verifier.verify(input.submission, { familyId, parentUserId: ctx.actor.parentUserId });
  if (!result.verified) throw new ConsentVerificationError();

  const row = {
    id: crypto.randomUUID(),
    familyId,
    parentUserId: ctx.actor.parentUserId,
    purpose: "vpc" as const,
    action: "granted" as const,
    method: input.verifier.method,
    noticeVersion: input.noticeVersion,
  };
  // A new consent cancels a deletion scheduled by an earlier withdrawal (SS-66), in the same batch.
  const [cancelAudit, cancel] = cancelWithdrawalDeletion(ctx.db, familyId, ctx.actor.parentUserId, Date.now());
  await ctx.db.batch([cancelAudit, cancel, ctx.db.insert(consentRecord).values(row), auditRow(ctx, familyId, row, "consent.granted")]);
  return currentStatus(ctx, familyId);
}

/**
 * Revoke verifiable parental consent for the family. Every separate consent
 * the family had granted (narration, sharing, co-authors...) is revoked with
 * it, since none of them stands without VPC; granting VPC again leaves them
 * off until the parent turns each one back on. From the next request the
 * policy refuses every child-data write and every child and co-author action
 * (packages/policy, `childDataActions`). The parent can still review,
 * download and delete the family's data. The same batch schedules the
 * deletion of all the family's child data in 30 days (SS-66), cancelled if
 * the parent gives consent again first. Returns the new (empty) status.
 */
export async function revokeParentalConsent(ctx: AccessContext, familyId: string): Promise<ConsentStatus> {
  const family = await loadFamilyScope(ctx.db, familyId);
  await authorize(ctx, "consent.record", { type: "family", family }, familyTarget(familyId));
  if (ctx.actor.kind !== "parent") throw new Error("consent.record allowed a non-parent");

  // Every purpose, not just those granted in the snapshot loaded above: each
  // revocation is written only if that purpose is granted when the batch
  // runs, so a toggle turned on by a concurrent request is revoked too
  // (./writes.ts). VPC last, so the separate consents are already off when
  // it goes. Nothing is written if nothing is granted.
  const purposes = [...consentPurposes].sort((a, b) => Number(a === "vpc") - Number(b === "vpc"));
  const [first, ...rest] = purposes.flatMap((purpose) =>
    conditionalConsentWrite(
      ctx,
      { familyId, purpose, action: "revoked", noticeVersion: lastGrantedNotice(familyId, purpose) },
      isGranted(familyId, purpose),
    ),
  );
  if (first === undefined) return currentStatus(ctx, familyId);
  // First, while VPC is still granted: schedule the deletion of the
  // family's child data in 30 days (SS-66), only if this batch is the one
  // that withdraws VPC.
  const [scheduleAudit, schedule] = scheduleWithdrawalDeletion(ctx.db, familyId, ctx.actor.parentUserId, Date.now());
  await ctx.db.batch([scheduleAudit, schedule, first, ...rest]);
  return currentStatus(ctx, familyId);
}
