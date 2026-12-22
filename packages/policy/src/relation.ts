import type { Actor } from "./actors";
import { familyOf, type BookResource, type PersonRef, type Resource } from "./resources";

/**
 * How an actor relates to a resource. Every rule is written in these terms.
 *
 * - `familyParent`: a parent of the family that owns the resource.
 * - `familyChild`: a child profile of that family.
 * - `coAuthor`: a parent from another family who is a contributor on the
 *   resource's book (invited by the owning family).
 * - `staff`: an admin.
 * - `system`: a background job (SS-35). It is in no family.
 * - `linkHolder`: a visitor, on the shared copy their own share link shows
 *   (SS-103), and on nothing else.
 * - `outsider`: anyone else, including a parent or child of another family.
 */
export type Relation = "familyParent" | "familyChild" | "coAuthor" | "staff" | "system" | "linkHolder" | "outsider";

export function relationTo(actor: Actor, resource: Resource): Relation {
  if (actor.kind === "admin") return "staff";
  if (actor.kind === "system") return "system";
  if (actor.kind === "visitor") {
    return resource.type === "sharedBook" && resource.shareLinkId === actor.shareLinkId ? "linkHolder" : "outsider";
  }

  const family = familyOf(resource);
  if (family === null) return "outsider";

  if (actor.familyId === family.familyId) {
    return actor.kind === "parent" ? "familyParent" : "familyChild";
  }

  if (actor.kind === "parent") {
    const book = bookOf(resource);
    if (book !== null && isContributor(book, { kind: "parent", parentUserId: actor.parentUserId })) {
      return "coAuthor";
    }
  }
  return "outsider";
}

/** The book a resource belongs to, if any. */
export function bookOf(resource: Resource): BookResource | null {
  switch (resource.type) {
    case "book":
      return resource;
    case "page":
    case "bookRoom":
      return resource.book;
    case "asset":
      return resource.book;
    default:
      return null;
  }
}

export function samePerson(a: PersonRef, b: PersonRef): boolean {
  if (a.kind === "parent" && b.kind === "parent") return a.parentUserId === b.parentUserId;
  if (a.kind === "child" && b.kind === "child") return a.childProfileId === b.childProfileId;
  return false;
}

export function isContributor(book: BookResource, person: PersonRef): boolean {
  return book.contributors.some((c) => samePerson(c, person));
}

/** The actor as a PersonRef, for comparing with credits and contributors. */
export function personOf(actor: Actor): PersonRef | null {
  switch (actor.kind) {
    case "parent":
      return { kind: "parent", parentUserId: actor.parentUserId };
    case "child":
      return { kind: "child", childProfileId: actor.childProfileId };
    default:
      return null;
  }
}
