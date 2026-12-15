import type { ChildActor, ConsentPurpose, ParentActor } from "@storybook-studio/policy";
import type { Database } from "../../src/access";
import { book, childProfile, consentRecord, contributor, family, page, parentUser } from "../../src/schema";

// Synthetic test data only: made-up IDs and nicknames, example.test emails.
// Seeding writes straight to the test database; application code never does.

export const ids = {
  famA: "fam-a",
  famB: "fam-b",
  famC: "fam-c",
  famNoConsent: "fam-n",
  parentA: "parent-a",
  parentB: "parent-b",
  parentC: "parent-c",
  parentN: "parent-n",
  childA: "child-a",
  siblingA: "sibling-a",
  childB: "child-b",
  bookA: "book-a",
  bookA2: "book-a2",
  childPage: "page-child",
  coAuthorPage: "page-coauthor",
  contribChildA: "contrib-child-a",
  contribParentB: "contrib-parent-b",
} as const;

export function parent(parentUserId: string, familyId: string, grownUpPinVerified = false): ParentActor {
  return { kind: "parent", parentUserId, familyId, grownUpPinVerified };
}

export function child(childProfileId: string, familyId: string, parentUserId: string): ChildActor {
  return { kind: "child", childProfileId, familyId, parentUserId };
}

export const actors = {
  parentA: parent(ids.parentA, ids.famA),
  coAuthorB: parent(ids.parentB, ids.famB),
  parentC: parent(ids.parentC, ids.famC),
  parentN: parent(ids.parentN, ids.famNoConsent),
  childA: child(ids.childA, ids.famA, ids.parentA),
  siblingA: child(ids.siblingA, ids.famA, ids.parentA),
  childB: child(ids.childB, ids.famB, ids.parentB),
};

export async function grant(db: Database, familyId: string, purposes: readonly ConsentPurpose[], parentUserId: string) {
  for (const purpose of purposes) {
    await db.insert(consentRecord).values({ familyId, parentUserId, purpose, action: "granted", method: "card_check", noticeVersion: "test-1" });
  }
}

export async function revoke(db: Database, familyId: string, purpose: ConsentPurpose, parentUserId: string) {
  await db.insert(consentRecord).values({ familyId, parentUserId, purpose, action: "revoked", noticeVersion: "test-1" });
}

export async function seed(db: Database): Promise<void> {
  await db.insert(family).values([ids.famA, ids.famB, ids.famC, ids.famNoConsent].map((id) => ({ id })));
  await db.insert(parentUser).values([
    { id: ids.parentA, familyId: ids.famA, name: "Parent A", email: "parent-a@example.test" },
    { id: ids.parentB, familyId: ids.famB, name: "Parent B", email: "parent-b@example.test" },
    { id: ids.parentC, familyId: ids.famC, name: "Parent C", email: "parent-c@example.test" },
    { id: ids.parentN, familyId: ids.famNoConsent, name: "Parent N", email: "parent-n@example.test" },
  ]);
  await grant(db, ids.famA, ["vpc", "co_authors"], ids.parentA);
  await grant(db, ids.famB, ["vpc"], ids.parentB);
  await grant(db, ids.famC, ["vpc"], ids.parentC);

  await db.insert(childProfile).values([
    { id: ids.childA, familyId: ids.famA, nickname: "Kid A", ageBand: "5-8", avatar: "avatar-fox", pinHash: "hash:synthetic" },
    { id: ids.siblingA, familyId: ids.famA, nickname: "Kid S", ageBand: "9-12", avatar: "avatar-owl", pinHash: "hash:synthetic" },
    { id: ids.childB, familyId: ids.famB, nickname: "Kid B", ageBand: "5-8", avatar: "avatar-cat", pinHash: "hash:synthetic" },
  ]);

  await db.insert(book).values([
    { id: ids.bookA, familyId: ids.famA, title: "Synthetic Book A", mode: "co" },
    { id: ids.bookA2, familyId: ids.famA, title: "Synthetic Book A2", mode: "parent" },
  ]);
  await db.insert(contributor).values([
    { id: ids.contribChildA, bookId: ids.bookA, childProfileId: ids.childA, role: "writer" },
    // Child A also draws book A's pictures (SS-87: page.illustrate needs the illustrator or editor role).
    { id: "contrib-child-a-illustrator", bookId: ids.bookA, childProfileId: ids.childA, role: "illustrator" },
    { id: ids.contribParentB, bookId: ids.bookA, parentUserId: ids.parentB, role: "writer", invitedByParentUserId: ids.parentA },
  ]);
  await db.insert(page).values([
    { id: ids.childPage, bookId: ids.bookA, position: 0, text: "Synthetic child text", writerContributorId: ids.contribChildA },
    { id: ids.coAuthorPage, bookId: ids.bookA, position: 1, text: "Synthetic adult text", writerContributorId: ids.contribParentB },
  ]);
}
