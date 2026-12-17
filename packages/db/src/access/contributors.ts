import type { PersonRef } from "@storybook-studio/policy";
import { and, eq, inArray, notExists, or, sql } from "drizzle-orm";
import { asset, book, bookModes, childProfile, contributor, contributorRoles, page, pageVersion, parentUser } from "../schema";
import { authorize } from "./authorize";
import { notOnLegalHold } from "./childDeletion";
import type { AccessContext } from "./context";
import { InvalidInputError } from "./errors";
import { loadBookResource } from "./loaders";
import { queueAssetMedia } from "./media/purge";
import { drawingsLeftByVersions } from "./pageVersionDrawings";

// Who works on a book, and in which roles (SS-87, product plan §4). A
// family's parent adds family members (the parent, or one of the family's
// children) with one or more roles: writer, illustrator, editor. One
// contributor row per person and role. People from outside the family join by
// invitation instead (`book.inviteCoAuthor`, a later ticket); their rows are
// never changed here.

export type ContributorRole = (typeof contributorRoles)[number];
export type BookMode = (typeof bookModes)[number];

export interface BookContributorView {
  readonly person: PersonRef;
  readonly roles: readonly ContributorRole[];
  /** False for an invited co-author from another family. */
  readonly inFamily: boolean;
}

const personColumns = {
  id: contributor.id,
  role: contributor.role,
  parentUserId: contributor.parentUserId,
  childProfileId: contributor.childProfileId,
};

function samePerson(row: { parentUserId: string | null; childProfileId: string | null }, person: PersonRef): boolean {
  return person.kind === "parent" ? row.parentUserId === person.parentUserId : row.childProfileId === person.childProfileId;
}

function personWhere(person: PersonRef) {
  return person.kind === "parent" ? eq(contributor.parentUserId, person.parentUserId) : eq(contributor.childProfileId, person.childProfileId);
}

/** Everyone on the book with their roles, in role order (`book.read`). */
export async function listBookContributors(ctx: AccessContext, bookId: string): Promise<BookContributorView[]> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", resource, { type: "book", id: bookId });
  if (resource === null) throw new Error("authorize() lets a missing book through");
  const familyId = resource.family.familyId;
  const rows = await ctx.db
    .select({ ...personColumns, parentFamily: parentUser.familyId })
    .from(contributor)
    .leftJoin(parentUser, eq(parentUser.id, contributor.parentUserId))
    .where(eq(contributor.bookId, bookId));
  const people: { person: PersonRef; roles: ContributorRole[]; inFamily: boolean }[] = [];
  for (const row of rows) {
    const person: PersonRef | null = row.childProfileId
      ? { kind: "child", childProfileId: row.childProfileId }
      : row.parentUserId
        ? { kind: "parent", parentUserId: row.parentUserId }
        : null;
    if (!person) continue;
    let entry = people.find((p) => samePerson(row, p.person));
    if (!entry) {
      // Children are always the book's family's (a child can't be invited); a parent is family when their account is.
      entry = { person, roles: [], inFamily: person.kind === "child" || row.parentFamily === familyId };
      people.push(entry);
    }
    entry.roles.push(row.role);
  }
  for (const p of people) p.roles.sort((a, b) => contributorRoles.indexOf(a) - contributorRoles.indexOf(b));
  return people;
}

/**
 * Set a family member's roles on the book (SS-87): add the roles they don't
 * have and remove the ones not listed. An empty list takes them off the book.
 * Adding is `book.addContributor` (VPC); taking every role away is
 * `book.removeContributor`. Only the book's own family's parent and children.
 * A role that a page's credit points at can't be removed: the page is
 * reassigned first (SS-88), so credits always name who did the work.
 */
export async function setBookContributor(
  ctx: AccessContext,
  bookId: string,
  person: PersonRef,
  roles: readonly ContributorRole[],
): Promise<BookContributorView[]> {
  const resource = await loadBookResource(ctx.db, bookId);
  const removingAll = Array.isArray(roles) && roles.length === 0;
  await authorize(ctx, removingAll ? "book.removeContributor" : "book.addContributor", resource, { type: "book", id: bookId });
  if (resource === null) throw new Error("authorize() lets a missing book through");
  if (!Array.isArray(roles) || roles.some((r) => !(contributorRoles as readonly string[]).includes(r))) throw new InvalidInputError("roles");
  const wanted = [...new Set(roles)];
  const familyId = resource.family.familyId;

  // The person must belong to this book's family.
  if (person?.kind === "child" && typeof person.childProfileId === "string") {
    const [row] = await ctx.db.select({ familyId: childProfile.familyId }).from(childProfile).where(eq(childProfile.id, person.childProfileId));
    if (row?.familyId !== familyId) throw new InvalidInputError("person");
  } else if (person?.kind === "parent" && typeof person.parentUserId === "string") {
    const [row] = await ctx.db.select({ familyId: parentUser.familyId }).from(parentUser).where(eq(parentUser.id, person.parentUserId));
    if (row?.familyId !== familyId) throw new InvalidInputError("person");
  } else {
    throw new InvalidInputError("person");
  }

  const current = await ctx.db.select(personColumns).from(contributor).where(and(eq(contributor.bookId, bookId), personWhere(person)));
  const toRemove = current.filter((row) => !wanted.includes(row.role));
  const toAdd = wanted.filter((role) => !current.some((row) => row.role === role));

  if (toRemove.length > 0) {
    const ids = toRemove.map((r) => r.id);
    const [credited] = await ctx.db
      .select({ id: page.id })
      .from(page)
      .where(and(eq(page.bookId, bookId), or(inArray(page.writerContributorId, ids), inArray(page.illustratorContributorId, ids))))
      .limit(1);
    if (credited) throw new InvalidInputError("credited");
  }

  const now = new Date();
  const removeIds = toRemove.map((r) => r.id);
  const inserts = toAdd.map((role) =>
    ctx.db.insert(contributor).values({
      id: crypto.randomUUID(),
      bookId,
      role,
      parentUserId: person.kind === "parent" ? person.parentUserId : null,
      childProfileId: person.kind === "child" ? person.childProfileId : null,
      createdAt: now,
    }),
  );
  if (removeIds.length === 0) {
    const [first, ...rest] = inserts;
    if (first) await ctx.db.batch([first, ...rest]);
    return listBookContributors(ctx, bookId);
  }
  // The credit check is repeated in the DELETE itself, so a page created
  // (and credited) after the read above still keeps its credit: the row
  // stays and the change is refused.
  // Saved page versions (SS-76) credited to the removed roles hold that
  // person's words or picture: they go with the role, in the same batch and
  // under the same conditions as the role rows, so a later deletion of the
  // person (a child's profile) can't miss them once their credit is gone.
  // Their earlier drawings nothing else holds go too; the R2 objects are
  // queued for the nightly deleted-media rule.
  const ids = sql.join(
    removeIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const removable = sql`${notOnLegalHold(familyId)} AND NOT EXISTS (SELECT 1 FROM page p WHERE p.book_id = ${bookId}
    AND (p.writer_contributor_id IN (${ids}) OR p.illustrator_contributor_id IN (${ids})))`;
  const theirs = (v: ReturnType<typeof sql.raw>) => sql`(${v}.book_id = ${bookId} AND (${v}.writer_contributor_id IN (${ids}) OR ${v}.illustrator_contributor_id IN (${ids})))`;
  const drawings = sql`asset.family_id = ${familyId} AND ${drawingsLeftByVersions(theirs)} AND ${removable}`;
  const [, , , deleted] = await ctx.db.batch([
    queueAssetMedia(ctx.db, crypto.randomUUID(), drawings),
    ctx.db.delete(asset).where(drawings),
    ctx.db.delete(pageVersion).where(sql`${theirs(sql.raw("page_version"))} AND ${removable}`),
    ctx.db
      .delete(contributor)
      .where(
        and(
          inArray(contributor.id, removeIds),
          eq(contributor.bookId, bookId),
          // Removing someone is a deletion: a legal hold keeps the rows, and the parent isn't told why.
          notOnLegalHold(familyId),
          notExists(
            ctx.db
              .select({ id: page.id })
              .from(page)
              .where(or(eq(page.writerContributorId, contributor.id), eq(page.illustratorContributorId, contributor.id))),
          ),
        ),
      )
      .returning({ id: contributor.id }),
    ...inserts,
  ]);
  if (deleted.length < removeIds.length) {
    const [stillCredited] = await ctx.db
      .select({ id: page.id })
      .from(page)
      .where(and(eq(page.bookId, bookId), or(inArray(page.writerContributorId, removeIds), inArray(page.illustratorContributorId, removeIds))))
      .limit(1);
    if (stillCredited) throw new InvalidInputError("credited");
  }
  return listBookContributors(ctx, bookId);
}

/** Set the book's mode: kid, parent or co-authored (`book.setMode`, parent-only). */
export async function setBookMode(ctx: AccessContext, bookId: string, mode: BookMode): Promise<{ readonly bookId: string; readonly mode: BookMode }> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.setMode", resource, { type: "book", id: bookId });
  if (!(bookModes as readonly string[]).includes(mode)) throw new InvalidInputError("mode");
  await ctx.db.update(book).set({ mode }).where(eq(book.id, bookId));
  return { bookId, mode };
}
