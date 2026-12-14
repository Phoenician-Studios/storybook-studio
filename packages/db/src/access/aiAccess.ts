import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { aiLevels, childProfile } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadPageResource } from "./loaders";

// The per-child AI level read path (SS-36). The AI client's access check
// (packages/ai, wired by SS-82) calls `getAiLevelForPage` before every AI
// call, so every AI endpoint reads the parent's setting from D1 through the
// policy layer. The level is the parent's setting about a child: it stays
// here, never in a feature-flag service. Flags (packages/flags) can only
// lower it further.
//
// The safest outcome wins: a child whose profile is missing, or a value that
// isn't a known level, counts as Off.

type AiLevel = (typeof aiLevels)[number];

const levelRank: Readonly<Record<AiLevel, number>> = { off: 0, light: 1, full: 2 };

const inputSchema = z.object({ pageId: z.string().min(1).max(64) }).strict();

export interface AiLevelForPage {
  /**
   * The level that applies to an AI call on the page: the lowest of the
   * acting child's level and the levels of every child credited on the page.
   * "full" only when no child is involved (an adult's own page).
   */
  readonly aiLevel: AiLevel;
}

function isAiLevel(value: unknown): value is AiLevel {
  return typeof value === "string" && (aiLevels as readonly string[]).includes(value);
}

/**
 * Read the AI level for one AI call on `pageId` (SS-36). Authorized as
 * `aiAccess.read` on the page: whoever may change the page, with VPC and the
 * family's `ai_features` consent. A denial throws `AccessDeniedError` (and is
 * audited); the AI client treats that as a refusal.
 *
 * The children whose level counts are taken from the session (the acting
 * child) and from the page's own credits, never from the caller, so a parent
 * can't use a helper on a child's page above that child's level.
 */
export async function getAiLevelForPage(ctx: AccessContext, input: { readonly pageId: string }): Promise<AiLevelForPage> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError("pageId");
  const { pageId } = parsed.data;

  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "aiAccess.read", resource, { type: "page", id: pageId });
  if (resource === null) return { aiLevel: "off" }; // unreachable: authorize throws on null

  const familyId = resource.book.family.familyId;
  const childIds = new Set<string>();
  if (ctx.actor.kind === "child") childIds.add(ctx.actor.childProfileId);
  for (const credit of resource.credits) if (credit.kind === "child") childIds.add(credit.childProfileId);
  if (childIds.size === 0) return { aiLevel: "full" };

  const rows = await ctx.db
    .select({ id: childProfile.id, aiLevel: childProfile.aiLevel })
    .from(childProfile)
    .where(and(eq(childProfile.familyId, familyId), inArray(childProfile.id, [...childIds])));

  // A child we couldn't find in the page's family (deleted, or a data error) counts as Off.
  if (rows.length !== childIds.size) return { aiLevel: "off" };
  let lowest: AiLevel = "full";
  for (const row of rows) {
    const level: AiLevel = isAiLevel(row.aiLevel) ? row.aiLevel : "off";
    if (levelRank[level] < levelRank[lowest]) lowest = level;
  }
  return { aiLevel: lowest };
}
