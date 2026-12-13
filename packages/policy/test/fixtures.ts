import type {
  AdminActor,
  AssetResource,
  BookResource,
  ChildActor,
  ConsentPurpose,
  FamilyResource,
  FamilyScope,
  PageResource,
  ParentActor,
} from "../src";
import { consentPurposes } from "../src";

// Synthetic test data only: made-up IDs, no names.

export function scope(familyId: string, consents: readonly ConsentPurpose[] = consentPurposes): FamilyScope {
  return { familyId, consents: new Set(consents) };
}

/** Family A has granted every consent. */
export const famA = scope("fam-a");
/** Family A before any consent. */
export const famANoConsent = scope("fam-a", []);
export const famB = scope("fam-b");

export const parentA: ParentActor = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false };
export const parentAWithPin: ParentActor = { ...parentA, grownUpPinVerified: true };
/** Parent of family B, invited as a co-author on bookA only. */
export const coAuthorB: ParentActor = { kind: "parent", parentUserId: "parent-b", familyId: "fam-b", grownUpPinVerified: true };
/** Parent of family C, invited to nothing in family A. */
export const parentC: ParentActor = { kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: true };

/** Child of family A, a contributor on bookA. */
export const childA: ChildActor = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" };
/** Another child of family A, not a contributor on bookA. */
export const siblingA: ChildActor = { kind: "child", childProfileId: "sibling-a", familyId: "fam-a", parentUserId: "parent-a" };
export const childB: ChildActor = { kind: "child", childProfileId: "child-b", familyId: "fam-b", parentUserId: "parent-b" };

export const admin: AdminActor = { kind: "admin", staffId: "staff-1" };

export const familyA: FamilyResource = { type: "family", family: famA };
export const familyANoConsent: FamilyResource = { type: "family", family: famANoConsent };

export function bookIn(family: FamilyScope, overrides: Partial<BookResource> = {}): BookResource {
  return {
    type: "book",
    family,
    bookId: "book-a",
    contributors: [
      { kind: "child", childProfileId: "child-a" },
      { kind: "parent", parentUserId: "parent-a" },
      { kind: "parent", parentUserId: "parent-b" },
    ],
    underStaffReview: false,
    ...overrides,
  };
}

export const bookA = bookIn(famA);
export const bookAUnderReview = bookIn(famA, { underStaffReview: true });
/** A family A book with no co-author invited. */
export const bookA2 = bookIn(famA, { bookId: "book-a2", contributors: [{ kind: "parent", parentUserId: "parent-a" }] });

/** A page on bookA written and drawn by childA. */
export const childPage: PageResource = {
  type: "page",
  book: bookA,
  pageId: "page-child",
  credits: [{ kind: "child", childProfileId: "child-a" }],
};
/** A page on bookA written by the co-author. */
export const coAuthorPage: PageResource = {
  type: "page",
  book: bookA,
  pageId: "page-adult",
  credits: [{ kind: "parent", parentUserId: "parent-b" }],
};

export function assetOn(book: BookResource | null, createdBy: AssetResource["createdBy"]): AssetResource {
  return { type: "asset", family: book?.family ?? famA, assetId: "asset-1", book, createdBy };
}
