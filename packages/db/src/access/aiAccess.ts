import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { aiLevels, childProfile } from "../schema";
import { authorize } from "./authorize";
import type { PageResource } from "@storybook-studio/policy";
import type { AccessContext } from "./context";
import type { Database } from "./db";
import { InvalidInputError } from "./errors";
import { loadPageResource } from "./loaders";

// The per-child AI level read path (SS-36, SS-82). The AI client's access
// check (packages/ai, wired at the boundary by SS-82) calls
// `getAiLevelForPage` before every AI call, so every AI endpoint reads the
// parent's setting from D1 through the policy layer. The level is the
// parent's setting about a child: it stays here, never in a feature-flag
// service. Flags (packages/flags) can only lower it further.
//
// Whose level counts (SS-82, settling SS-36's open product choice, the
// safest reading): the acting child, every child credited on the page, and
// every child who is a contributor on the book. So a parent or an invited
// co-author working anywhere in a book a child is part of is held to the
// lowest level among those children, even on a page of their own or a page
// nobody is credited on yet. Full only on a book with no child in it.
//
// The safest outcome wins: a child whose profile is missing, or a value that
// isn't a known level, counts as Off.

type AiLevel = (typeof aiLevels)[number];

const levelRank: Readonly<Record<AiLevel, number>> = { off: 0, light: 1, full: 2 };

const inputSchema = z.object({ pageId: z.string().min(1).max(64) }).strict();

export interface AiLevelForPage {
  /**
   * The level that applies to an AI call on the page: the lowest of the
   * acting child's level, the levels of every child credited on the page and
   * of every child contributor on the book. "full" only when no child is
   * involved (an adult's book).
   */
  readonly aiLevel: AiLevel;
  /**
   * Where the call lands, from D1 and the session, never from the caller:
   * the page's book and that book's family, and the acting child (null for a
   * parent). The AI access check refuses a call whose context disagrees.
   */
  readonly scope: {
    readonly familyId: string;
    readonly bookId: string;
    readonly childProfileId: string | null;
  };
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
 * child), the page's credits and the book's contributors, never from the
 * caller, so a parent can't use a helper in a child's book above that
 * child's level.
 */
export async function getAiLevelForPage(ctx: AccessContext, input: { readonly pageId: string }): Promise<AiLevelForPage> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new InvalidInputError("pageId");
  const { pageId } = parsed.data;

  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "aiAccess.read", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");

  const actingChild = ctx.actor.kind === "child" ? ctx.actor.childProfileId : null;
  return aiLevelOnPage(ctx.db, resource, actingChild);
}

/**
 * The AI level for a call on the page by `actingChild` (null for a parent),
 * and the scope. Internal: callers authorize first. `getAiLevelForPage` uses
 * the session's child; the Magic Polish job (SS-83) the request's child.
 */
export async function aiLevelOnPage(db: Database, resource: PageResource, actingChild: string | null): Promise<AiLevelForPage> {
  const familyId = resource.book.family.familyId;
  const scope = { familyId, bookId: resource.book.bookId, childProfileId: actingChild };
  const childIds = new Set<string>();
  if (actingChild !== null) childIds.add(actingChild);
  for (const credit of resource.credits) if (credit.kind === "child") childIds.add(credit.childProfileId);
  for (const person of resource.book.contributors) if (person.kind === "child") childIds.add(person.childProfileId);
  if (childIds.size === 0) return { aiLevel: "full", scope };

  const rows = await db
    .select({ id: childProfile.id, aiLevel: childProfile.aiLevel })
    .from(childProfile)
    .where(and(eq(childProfile.familyId, familyId), inArray(childProfile.id, [...childIds])));

  // A child we couldn't find in the page's family (deleted, or a data error) counts as Off.
  if (rows.length !== childIds.size) return { aiLevel: "off", scope };
  let lowest: AiLevel = "full";
  for (const row of rows) {
    const level: AiLevel = isAiLevel(row.aiLevel) ? row.aiLevel : "off";
    if (levelRank[level] < levelRank[lowest]) lowest = level;
  }
  return { aiLevel: lowest, scope };
}
