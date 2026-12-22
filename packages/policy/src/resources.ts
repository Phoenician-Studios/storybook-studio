// What is being acted on. Data-access modules load these attributes from D1
// (the resource's own row, its book's contributors and its family's current
// consents) before asking the policy. The policy never queries anything.

/**
 * Consent purposes, one per non-integral use (CLAUDE.md: don't bundle them).
 * Must match `consentPurposes` in packages/db/src/schema/enums.ts; a test in
 * packages/db checks that.
 */
export const consentPurposes = [
  "vpc",
  "ai_features",
  "narration",
  "voice_input",
  "gallery",
  "co_authors",
  "share_links",
  "analytics",
] as const;

export type ConsentPurpose = (typeof consentPurposes)[number];

/**
 * The family that owns a resource, with the consents that family currently
 * has granted (family-wide: the latest consent row per purpose is `granted`).
 * Consent belongs to the family whose child's data it is, so it is read from
 * the resource's family, not from the actor's.
 */
export interface FamilyScope {
  readonly familyId: string;
  readonly consents: ReadonlySet<ConsentPurpose>;
}

/** A person credited on, or contributing to, a book. */
export type PersonRef =
  | { readonly kind: "parent"; readonly parentUserId: string }
  | { readonly kind: "child"; readonly childProfileId: string };

/** A family itself, also the target for family-wide actions (create a book, place an order...). */
export interface FamilyResource {
  readonly type: "family";
  readonly family: FamilyScope;
}

export interface ChildProfileResource {
  readonly type: "childProfile";
  readonly family: FamilyScope;
  readonly childProfileId: string;
}

/**
 * Contributor roles (SS-87): writer (words), illustrator (pictures), editor
 * (both). Must match `contributorRoles` in packages/db/src/schema/enums.ts;
 * a test in packages/db checks that.
 */
export const contributorRoles = ["writer", "illustrator", "editor"] as const;
export type ContributorRole = (typeof contributorRoles)[number];

/** One role a family child holds on a book. */
export interface ChildRole {
  readonly childProfileId: string;
  readonly role: ContributorRole;
}

export interface BookResource {
  readonly type: "book";
  readonly family: FamilyScope;
  readonly bookId: string;
  /** Everyone with a contributor row on the book, in any role. */
  readonly contributors: readonly PersonRef[];
  /**
   * The roles of the children on the book (SS-87). A child may change only
   * the parts of a page their roles cover; grown-ups are not limited by role.
   */
  readonly childRoles: readonly ChildRole[];
  /**
   * True while the book is in a staff queue (an open moderation flag, a
   * review hold such as `needs_review` or `blocked`, SS-110, or an active
   * print job). Staff may read or review a book only then.
   */
  readonly underStaffReview: boolean;
}

/**
 * A book's live editing room (SS-121): the Durable Object that holds the
 * book's Yjs document. The book, plus whether its family is on legal hold
 * (SS-167): a hold closes live editing, so the content stays as it is.
 */
export interface BookRoomResource {
  readonly type: "bookRoom";
  readonly book: BookResource;
  readonly familyOnLegalHold: boolean;
}

export interface PageResource {
  readonly type: "page";
  readonly book: BookResource;
  readonly pageId: string;
  /** The page's writer and illustrator credits. */
  readonly credits: readonly PersonRef[];
}

export interface AssetResource {
  readonly type: "asset";
  readonly family: FamilyScope;
  readonly assetId: string;
  /** The book the asset belongs to, or null for a family-level asset. */
  readonly book: BookResource | null;
  readonly createdBy: PersonRef | null;
}

/** Where a family share link stands (SS-103). The data-access layer works it out; the policy has no clock. */
export type ShareLinkState = "active" | "expired" | "revoked";

/**
 * The copy of a book that one family share link shows (SS-103): the link, the
 * book's family (whose consent it needs) and whether the link still works.
 */
export interface SharedBookResource {
  readonly type: "sharedBook";
  readonly family: FamilyScope;
  readonly bookId: string;
  readonly shareLinkId: string;
  readonly state: ShareLinkState;
}

export interface OrderResource {
  readonly type: "order";
  readonly family: FamilyScope;
  readonly orderId: string;
}

/** A message someone wants to send. There is no messaging feature yet; this keeps it closed. */
export interface MessageResource {
  readonly type: "message";
  readonly family: FamilyScope;
  readonly recipient: { readonly kind: "parent" | "child"; readonly familyId: string };
}

/**
 * The whole database, as one unit: the target of the nightly backup export
 * (SS-35). It belongs to no family.
 */
export interface DatabaseResource {
  readonly type: "database";
}

/** The staff moderation and print-QA queue. */
export interface StaffQueueResource {
  readonly type: "staffQueue";
}

export type Resource =
  | FamilyResource
  | ChildProfileResource
  | BookResource
  | PageResource
  | BookRoomResource
  | AssetResource
  | SharedBookResource
  | OrderResource
  | MessageResource
  | StaffQueueResource
  | DatabaseResource;

/** The family a resource belongs to, or null for staff-only resources. */
export function familyOf(resource: Resource): FamilyScope | null {
  switch (resource.type) {
    case "page":
    case "bookRoom":
      return resource.book.family;
    case "staffQueue":
    case "database":
      return null;
    default:
      return resource.family;
  }
}
