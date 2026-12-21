import { asc, eq } from "drizzle-orm";
import { childProfile, contributor, parentUser } from "../schema";
import { authorize } from "./authorize";
import type { AccessContext } from "./context";
import { loadBookResource } from "./loaders";
import { grownUpFirstName } from "./personNames";

// Names for live presence on a book (SS-122). The book room shares only
// person IDs and the page each person has open ("parent" or "child" and the
// ID, docs/live-editing.md); the editor turns them into these names to show
// "Kid A is on page 4". Nothing here is stored or sent anywhere else.
//
// Only names the reader already sees in the app: a child's nickname and
// avatar, a grown-up's first name (personNames.ts). The book's people (the
// family's parents and everyone with a role on it) are named to everyone who
// may read the book. The family's other children are named only to the
// family itself, so an invited co-author never learns the nickname of a
// child the book doesn't show.

export interface BookPersonName {
  readonly kind: "parent" | "child";
  /** The parent user or child profile ID, as the book room sends it. */
  readonly id: string;
  readonly name: string;
  /** A child's preset avatar key; null for a grown-up. */
  readonly avatar: string | null;
}

/** Who may appear in the book's room, with the name to show for each (`book.read`). */
export async function listBookPeople(ctx: AccessContext, bookId: string): Promise<BookPersonName[]> {
  const resource = await loadBookResource(ctx.db, bookId);
  await authorize(ctx, "book.read", resource, { type: "book", id: bookId });
  if (resource === null) throw new Error("authorize() lets a missing book through");
  const familyId = resource.family.familyId;
  const inFamily = (ctx.actor.kind === "parent" || ctx.actor.kind === "child") && ctx.actor.familyId === familyId;

  const kidColumns = { id: childProfile.id, nickname: childProfile.nickname, avatar: childProfile.avatar };
  const grownUpColumns = { id: parentUser.id, name: parentUser.name };
  const onBookKids = ctx.db
    .selectDistinct(kidColumns)
    .from(contributor)
    .innerJoin(childProfile, eq(childProfile.id, contributor.childProfileId))
    .where(eq(contributor.bookId, bookId))
    .orderBy(asc(childProfile.nickname));
  const familyGrownUps = ctx.db.select(grownUpColumns).from(parentUser).where(eq(parentUser.familyId, familyId));
  const onBookGrownUps = ctx.db
    .selectDistinct(grownUpColumns)
    .from(contributor)
    .innerJoin(parentUser, eq(parentUser.id, contributor.parentUserId))
    .where(eq(contributor.bookId, bookId));
  const familyKids = ctx.db.select(kidColumns).from(childProfile).where(eq(childProfile.familyId, familyId)).orderBy(asc(childProfile.nickname));

  const [kidsOnBook, grownUpsInFamily, grownUpsOnBook, otherKids] = inFamily
    ? await ctx.db.batch([onBookKids, familyGrownUps, onBookGrownUps, familyKids])
    : [...(await ctx.db.batch([onBookKids, familyGrownUps, onBookGrownUps])), []];

  const people = new Map<string, BookPersonName>();
  for (const kid of [...kidsOnBook, ...otherKids]) {
    const key = `child:${kid.id}`;
    if (!people.has(key)) people.set(key, { kind: "child", id: kid.id, name: kid.nickname, avatar: kid.avatar });
  }
  for (const grownUp of [...grownUpsInFamily, ...grownUpsOnBook]) {
    const key = `parent:${grownUp.id}`;
    if (!people.has(key)) people.set(key, { kind: "parent", id: grownUp.id, name: grownUpFirstName(grownUp.name), avatar: null });
  }
  return [...people.values()];
}
