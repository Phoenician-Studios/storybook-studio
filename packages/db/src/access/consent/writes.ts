import type { ConsentPurpose } from "@storybook-studio/policy";
import { sql, type SQL } from "drizzle-orm";
import { auditLog, consentRecord } from "../../schema";
import { consentPurposes } from "../../schema/enums";
import type { AccessContext } from "../context";
import type { Database } from "../db";

// Conditional consent writes (SS-62). D1 has no interactive transactions, but
// each batch runs atomically and batches don't interleave. So a write that
// depends on the family's current consents puts that condition in its own
// SQL, evaluated when the batch runs, instead of trusting a snapshot loaded
// earlier in the request. A grant that races a VPC withdrawal then either
// lands before it (and is revoked by it) or finds VPC gone (and writes
// nothing).

/** The action of the family-wide consent row that currently decides `purpose` ('granted', 'revoked' or NULL). */
export function latestAction(familyId: string, purpose: ConsentPurpose): SQL {
  return sql`(SELECT action FROM consent_record WHERE family_id = ${familyId} AND child_profile_id IS NULL AND purpose = ${purpose} ORDER BY recorded_at DESC, rowid DESC LIMIT 1)`;
}

/** `purpose` is granted for the family right now. */
export function isGranted(familyId: string, purpose: ConsentPurpose): SQL {
  return sql`${latestAction(familyId, purpose)} = 'granted'`;
}

/** The notice version `purpose` was last granted under, for its revocation row. */
export function lastGrantedNotice(familyId: string, purpose: ConsentPurpose): SQL {
  return sql`COALESCE((SELECT notice_version FROM consent_record WHERE family_id = ${familyId} AND child_profile_id IS NULL AND purpose = ${purpose} AND action = 'granted' ORDER BY recorded_at DESC, rowid DESC LIMIT 1), 'unknown')`;
}

/**
 * `recorded_at` for a new row: now, but never earlier than the family's
 * newest consent row. "Latest row wins" orders by recorded_at, then rowid, so
 * this keeps that order the order the writes committed in, even when a
 * request's clock reading is older than a row a concurrent request wrote.
 */
function notBefore(familyId: string, now: number): SQL {
  return sql`MAX(${now}, COALESCE((SELECT MAX(recorded_at) FROM consent_record WHERE family_id = ${familyId}), 0))`;
}

export interface ConditionalConsentRow {
  readonly familyId: string;
  readonly purpose: ConsentPurpose;
  readonly action: "granted" | "revoked";
  /** A literal version, or SQL that yields one (see lastGrantedNotice). */
  readonly noticeVersion: string | SQL;
}

/**
 * The audit row and the consent row for one separate-consent change (method
 * null), each inserted only if `condition` holds when the batch runs. The
 * audit row comes first: it doesn't change consent_record, so both see the
 * same state. Put both in one `db.batch`. The actor is the family's parent
 * (consent.record and consent.grantSeparate are parent-only).
 */
export function conditionalConsentWrite(ctx: AccessContext, row: ConditionalConsentRow, condition: SQL) {
  const parentUserId = ctx.actor.kind === "parent" ? ctx.actor.parentUserId : null;
  const id = crypto.randomUUID();
  const now = Date.now();
  const auditAction = row.action === "granted" ? "consent.granted" : "consent.revoked";
  // insert().select() lists every column in schema order, so the SELECTs
  // below follow the column order in schema/safety.ts.
  const audit = ctx.db.insert(auditLog).select(sql`
    SELECT ${crypto.randomUUID()}, ${now}, ${row.familyId}, 'parent', ${parentUserId}, ${auditAction}, 'consent_record', ${id},
      json_object('purpose', ${row.purpose}, 'method', NULL, 'noticeVersion', ${row.noticeVersion})
    WHERE ${condition}`);
  const consent = ctx.db.insert(consentRecord).select(sql`
    SELECT ${id}, ${row.familyId}, ${parentUserId}, NULL, ${row.purpose}, ${row.action}, NULL, ${row.noticeVersion}, ${notBefore(row.familyId, now)}
    WHERE ${condition}`);
  return [audit, consent] as const;
}

/**
 * Deleting the whole account (SS-165) ends every consent: for each
 * family-wide purpose granted when the batch runs, a `revoked` row (one per
 * purpose, never bundled) and a `consent.revoked` audit row (IDs, the purpose
 * and `reason: account_deleted`), each only if `condition` holds then. Put
 * them in the deletion batch. The kept consent records then show that consent
 * ended with the account, and every write that re-checks VPC in SQL (a child
 * profile being created at that moment, for one) finds none.
 */
export function closingConsentRevocations(
  db: Database,
  familyId: string,
  actor: { readonly type: "parent" | "system"; readonly id: string | null },
  condition: SQL,
) {
  const now = Date.now();
  const parentUserId = actor.type === "parent" ? actor.id : null;
  return consentPurposes.flatMap((purpose) => {
    const id = crypto.randomUUID();
    const when = sql`${isGranted(familyId, purpose)} AND ${condition}`;
    return [
      db.insert(auditLog).select(sql`
        SELECT ${crypto.randomUUID()}, ${now}, ${familyId}, ${actor.type}, ${actor.id}, 'consent.revoked', 'consent_record', ${id},
          json_object('purpose', ${purpose}, 'method', NULL, 'reason', 'account_deleted')
        WHERE ${when}`),
      db.insert(consentRecord).select(sql`
        SELECT ${id}, ${familyId}, ${parentUserId}, NULL, ${purpose}, 'revoked', NULL, ${lastGrantedNotice(familyId, purpose)}, ${notBefore(familyId, now)}
        WHERE ${when}`),
    ] as const;
  });
}
