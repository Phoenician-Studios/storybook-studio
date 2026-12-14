import { isSeparateConsentPurpose, type SeparateConsentPurpose } from "@storybook-studio/policy";
import { sql } from "drizzle-orm";
import { authorize } from "../authorize";
import type { AccessContext } from "../context";
import { AccessDeniedError, InvalidInputError } from "../errors";
import { loadFamilyScope } from "../loaders";
import { currentStatus, familyTarget, noticeVersionPattern, type ConsentStatus } from "./consent";
import { conditionalConsentWrite, isGranted } from "./writes";

// Separate-consent toggles (SS-62): one per non-integral purpose in the
// integral/separate-consent table (packages/policy/src/disclosures.ts). Each
// change appends a consent_record row and an audit_log row in one batch, like
// VPC. Every toggle is off until the parent turns it on: no row means off.
// The write re-checks its conditions in SQL when the batch runs (./writes.ts),
// so a grant can't slip in after a concurrent VPC withdrawal.

export interface SeparateConsentChange {
  /** One purpose from the table. VPC has its own flow (recordParentalConsent). */
  readonly purpose: SeparateConsentPurpose;
  /** `true` turns the toggle on, `false` turns it off. */
  readonly granted: boolean;
  /** The direct notice the parent was shown when they made the choice. */
  readonly noticeVersion: string;
}

/**
 * Turn one separate-consent toggle on or off for the signed-in parent's
 * family. Turning one on needs VPC on record (`consent.grantSeparate`);
 * turning one off is always open to the family's parent (`consent.record`),
 * and takes effect on the next request. Writes nothing if the toggle is
 * already in the asked-for state. Returns the new status.
 *
 * The policy check runs on the family as loaded; the write itself happens
 * only if, when it runs, VPC is still granted (for a grant) and the toggle
 * is still in the other state. If VPC was withdrawn in between, nothing is
 * written and AccessDeniedError("consent_required") is thrown.
 *
 * Throws AccessDeniedError (not this family's parent, or no VPC yet when
 * turning a toggle on) or InvalidInputError (a purpose without a toggle, or a
 * malformed notice version).
 */
export async function setSeparateConsent(
  ctx: AccessContext,
  familyId: string,
  change: SeparateConsentChange,
): Promise<ConsentStatus> {
  const family = await loadFamilyScope(ctx.db, familyId);
  const resource = { type: "family", family } as const;
  await authorize(ctx, change.granted ? "consent.grantSeparate" : "consent.record", resource, familyTarget(familyId));
  if (ctx.actor.kind !== "parent") throw new Error("consent.record allowed a non-parent");
  // Callers can be plain JavaScript; only purposes with a toggle are recorded here.
  if (!isSeparateConsentPurpose(change.purpose)) throw new InvalidInputError("purpose");
  if (!noticeVersionPattern.test(change.noticeVersion)) throw new InvalidInputError("noticeVersion");

  if (family.consents.has(change.purpose) === change.granted) return currentStatus(ctx, familyId);

  const purpose = change.purpose;
  const condition = change.granted
    ? sql`${isGranted(familyId, "vpc")} AND NOT COALESCE(${isGranted(familyId, purpose)}, 0)`
    : isGranted(familyId, purpose);
  const [audit, consent] = conditionalConsentWrite(
    ctx,
    { familyId, purpose, action: change.granted ? "granted" : "revoked", noticeVersion: change.noticeVersion },
    condition,
  );
  await ctx.db.batch([audit, consent]);

  const status = await currentStatus(ctx, familyId);
  // VPC was withdrawn after the policy check: the grant was not written.
  if (change.granted && !status.granted.includes("vpc")) throw new AccessDeniedError("consent_required");
  return status;
}
