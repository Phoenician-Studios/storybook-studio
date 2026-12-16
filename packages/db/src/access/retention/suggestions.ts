import { and, eq, isNotNull, sql } from "drizzle-orm";
import { family, suggestion } from "../../schema";
import { authorize } from "../authorize";
import { notOnLegalHold } from "../childDeletion";
import type { AccessContext } from "../context";
import { loadFamilyScope } from "../loaders";
import type { RetentionPurgeResult } from "./purge";
import { nightlyLimit } from "./shared";

/**
 * Suggestions already taken or dismissed (SS-90) that a legal hold kept:
 * taking or dismissing one deletes it at once, except while its family is on
 * legal hold, when it is only marked `decided_at` and hidden. This deletes
 * those rows once the hold has ended. Retention job only; families still on
 * hold are skipped and counted.
 */
export async function purgeDecidedSuggestions(ctx: AccessContext): Promise<RetentionPurgeResult> {
  const heldRow = await ctx.db.get<{ n: number } | undefined>(
    sql`SELECT count(*) AS n FROM suggestion s JOIN family f ON f.id = s.family_id WHERE s.decided_at IS NOT NULL AND f.legal_hold`,
  );
  const families = await ctx.db
    .selectDistinct({ familyId: suggestion.familyId })
    .from(suggestion)
    .innerJoin(family, eq(family.id, suggestion.familyId))
    .where(and(isNotNull(suggestion.decidedAt), sql`NOT ${family.legalHold}`))
    .limit(nightlyLimit);
  let deleted = 0;
  for (const { familyId } of families) {
    const scope = await loadFamilyScope(ctx.db, familyId);
    await authorize(ctx, "retention.purgeFamilyData", { type: "family", family: scope }, { type: "suggestion", id: null });
    const removed = await ctx.db
      .delete(suggestion)
      .where(and(eq(suggestion.familyId, familyId), isNotNull(suggestion.decidedAt), notOnLegalHold(familyId)))
      .returning({ id: suggestion.id });
    deleted += removed.length;
  }
  return { deleted, held: Number(heldRow?.n ?? 0), filesPending: 0 };
}
