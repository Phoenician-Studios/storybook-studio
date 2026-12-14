import { isSeparateConsentPurpose, type SeparateConsentPurpose } from "@storybook-studio/policy";
import { consentRecord } from "../../schema";
import { authorize } from "../authorize";
import type { AccessContext } from "../context";
import { InvalidInputError } from "../errors";
import { loadFamilyScope } from "../loaders";
import { auditRow, currentStatus, familyTarget, noticeVersionPattern, type ConsentStatus } from "./consent";

// Separate-consent toggles (SS-62): one per non-integral purpose in the
// integral/separate-consent table (packages/policy/src/disclosures.ts). Each
// change appends a consent_record row and an audit_log row in one batch, like
// VPC. Every toggle is off until the parent turns it on: no row means off.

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

  const row = {
    id: crypto.randomUUID(),
    familyId,
    parentUserId: ctx.actor.parentUserId,
    purpose: change.purpose,
    action: change.granted ? ("granted" as const) : ("revoked" as const),
    method: null,
    noticeVersion: change.noticeVersion,
  };
  await ctx.db.batch([
    ctx.db.insert(consentRecord).values(row),
    auditRow(ctx, familyId, row, change.granted ? "consent.granted" : "consent.revoked"),
  ]);
  return currentStatus(ctx, familyId);
}
