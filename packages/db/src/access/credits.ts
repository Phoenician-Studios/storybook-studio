import type { Actor, PersonRef } from "@storybook-studio/policy";
import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { auditLog, contributor, page } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { AccessDeniedError, InvalidInputError } from "./errors";
import { loadBookResource, loadPageResource } from "./loaders";

// Page credits (SS-88, product plan §4): each page records who wrote its words
// and who drew its picture, as contributor rows of the book. The server sets
// them from the actor who does the work; the client never sends a credit.
//
// - Saving the first words (or the first picture) on a page credits the person
//   saving, when that part is uncredited or still empty. Credits the outline
//   gave (SS-70) are defaults until someone does the work.
// - Once a part has content, only `reassignPageCredit` (parent-only, logged)
//   changes its credit. Co-editing a filled part never moves it.

export type CreditPart = "writer" | "illustrator";

/** The roles that cover each part (SS-87); the part's own role first. */
const coveringRoles = { writer: ["writer", "editor"], illustrator: ["illustrator", "editor"] } as const;

function actorPerson(actor: Actor): PersonRef | null {
  if (actor.kind === "child") return { kind: "child", childProfileId: actor.childProfileId };
  if (actor.kind === "parent") return { kind: "parent", parentUserId: actor.parentUserId };
  return null;
}

function personWhere(person: PersonRef): SQL {
  return person.kind === "parent" ? eq(contributor.parentUserId, person.parentUserId) : eq(contributor.childProfileId, person.childProfileId);
}

/**
 * The contributor row the actor is credited with for `part` on the book, and
 * any statement to run before crediting. A child always has a covering role
 * row (the policy requires it, SS-87). An invited co-author is credited with a
 * covering row, or else their own invited row. The family's parent gets a
 * row in the part's own role when they have none: doing the work puts them on
 * the book.
 */
export async function creditFor(ctx: AccessContext, bookId: string, part: CreditPart) {
  const person = actorPerson(ctx.actor);
  if (person === null) return null;
  const rows = await ctx.db
    .select({ id: contributor.id, role: contributor.role })
    .from(contributor)
    .where(and(eq(contributor.bookId, bookId), personWhere(person)));
  for (const role of coveringRoles[part]) {
    const row = rows.find((r) => r.role === role);
    if (row) return { contributorId: sql`${row.id}`, addParent: null };
  }
  if (person.kind === "child") return null;
  const [any] = rows;
  if (any) return { contributorId: sql`${any.id}`, addParent: null };
  // The family's parent, with no row on the book yet. Insert-or-keep, then
  // credit whichever row is there, so a concurrent save can't make two.
  const addParent = ctx.db
    .insert(contributor)
    .values({ id: crypto.randomUUID(), bookId, parentUserId: person.parentUserId, role: part })
    .onConflictDoNothing();
  const contributorId = sql`(SELECT ${contributor.id} FROM ${contributor} WHERE ${contributor.bookId} = ${bookId} AND ${contributor.parentUserId} = ${person.parentUserId} AND ${contributor.role} = ${part})`;
  return { contributorId, addParent };
}

export interface PageCreditsView {
  readonly pageId: string;
  readonly position: number;
  readonly writer: PersonRef | null;
  readonly illustrator: PersonRef | null;
}

function personOfRow(row: { parentUserId: string | null; childProfileId: string | null } | undefined): PersonRef | null {
  if (!row) return null;
  if (row.childProfileId !== null) return { kind: "child", childProfileId: row.childProfileId };
  if (row.parentUserId !== null) return { kind: "parent", parentUserId: row.parentUserId };
  return null;
}

/** Each page's writer and illustrator, in page order (`book.read`). */
export async function listPageCredits(ctx: AccessContext, bookId: string): Promise<PageCreditsView[]> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", resource, { type: "book", id: bookId });
  const pages = await ctx.db
    .select({ id: page.id, position: page.position, writer: page.writerContributorId, illustrator: page.illustratorContributorId })
    .from(page)
    .where(eq(page.bookId, bookId))
    .orderBy(asc(page.position));
  const people = new Map(
    (
      await ctx.db
        .select({ id: contributor.id, parentUserId: contributor.parentUserId, childProfileId: contributor.childProfileId })
        .from(contributor)
        .where(eq(contributor.bookId, bookId))
    ).map((c) => [c.id, c]),
  );
  return pages.map((p) => ({
    pageId: p.id,
    position: p.position,
    writer: personOfRow(p.writer === null ? undefined : people.get(p.writer)),
    illustrator: personOfRow(p.illustrator === null ? undefined : people.get(p.illustrator)),
  }));
}

/**
 * Give a page's words or picture to someone else (SS-88): the only way a
 * credit changes once the work is done. The family's parent only
 * (`page.reassignCredit`), logged with IDs only. The new person must be on
 * the book in a role that covers the part (writer or editor for the words,
 * illustrator or editor for the picture), else `InvalidInputError("person")`.
 */
export async function reassignPageCredit(ctx: AccessContext, pageId: string, part: CreditPart, person: PersonRef): Promise<PageCreditsView> {
  const resource = await loadPageResource(ctx.db, pageId);
  await authorize(ctx, "page.reassignCredit", resource, { type: "page", id: pageId });
  if (resource === null) throw new Error("authorize() lets a missing page through");
  if (part !== "writer" && part !== "illustrator") throw new InvalidInputError("part");
  const bookId = resource.book.bookId;
  const [target] = await ctx.db
    .select({ id: contributor.id })
    .from(contributor)
    .where(and(eq(contributor.bookId, bookId), personWhere(person), inArray(contributor.role, [...coveringRoles[part]])))
    .orderBy(sql`CASE ${contributor.role} WHEN 'editor' THEN 1 ELSE 0 END`)
    .limit(1);
  if (!target) throw new InvalidInputError("person");
  const [before] = await ctx.db
    .select({ writer: page.writerContributorId, illustrator: page.illustratorContributorId })
    .from(page)
    .where(eq(page.id, pageId));
  if (!before) throw new AccessDeniedError("not_found");
  const previous = part === "writer" ? before.writer : before.illustrator;
  if (previous !== target.id) {
    const actorId = ctx.actor.kind === "parent" ? ctx.actor.parentUserId : null;
    await ctx.db.batch([
      // Credit and layout changes don't move the text's own timestamp (SS-106).
      ctx.db
        .update(page)
        .set(part === "writer" ? { writerContributorId: target.id } : { illustratorContributorId: target.id })
        .where(eq(page.id, pageId)),
      ctx.db.insert(auditLog).values({
        familyId: resource.book.family.familyId,
        actorType: "parent",
        actorId,
        action: "page.credit_reassigned",
        resourceType: "page",
        resourceId: pageId,
        metadata: { part, from: previous, to: target.id },
      }),
    ]);
  }
  const credits = await listPageCredits(ctx, bookId);
  const view = credits.find((c) => c.pageId === pageId);
  if (!view) throw new AccessDeniedError("not_found");
  return view;
}
