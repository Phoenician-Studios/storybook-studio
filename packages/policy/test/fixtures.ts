import type {
  Action,
  AdminActor,
  AssetResource,
  BookResource,
  BookRoomResource,
  ChildActor,
  ConsentPurpose,
  FamilyResource,
  FamilyScope,
  PageResource,
  ParentActor,
  Resource,
  ResourceFor,
  SharedBookResource,
  SystemActor,
  VisitorActor,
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

/** Staff member staff-1 viewing the app as parentA (SS-190, the god view). */
export const staffViewParentA: ParentActor = { ...parentA, staffView: { staffId: "staff-1", viewId: "view-1" } };
/** The same view with a grown-up PIN flag that must never count. */
export const staffViewParentAWithPin: ParentActor = { ...staffViewParentA, grownUpPinVerified: true };
/** Staff member staff-1 viewing childA's kid screens (SS-190). */
export const staffViewChildA: ChildActor = { ...childA, staffView: { staffId: "staff-1", viewId: "view-2" } };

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
    // child-a writes and draws bookA (SS-87).
    childRoles: [
      { childProfileId: "child-a", role: "writer" },
      { childProfileId: "child-a", role: "illustrator" },
    ],
    underStaffReview: false,
    ...overrides,
  };
}

export const bookA = bookIn(famA);
export const bookAUnderReview = bookIn(famA, { underStaffReview: true });
/** A family A book with no co-author invited. */
export const bookA2 = bookIn(famA, { bookId: "book-a2", contributors: [{ kind: "parent", parentUserId: "parent-a" }], childRoles: [] });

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

export const childProfileA = { type: "childProfile", family: famA, childProfileId: "child-a" } as const;
export const orderA = { type: "order", family: famA, orderId: "order-a" } as const;
export const msgToParentA = { type: "message", family: famA, recipient: { kind: "parent", familyId: "fam-a" } } as const;
export const staffQueue = { type: "staffQueue" } as const;
export const database = { type: "database" } as const;

/** The nightly backup job (SS-35). */
export const backupJob: SystemActor = { kind: "system", job: "backup" };
/** The nightly retention sweep (SS-66). */
export const retentionJob: SystemActor = { kind: "system", job: "retention" };
/** The print renderer (SS-97), the print-render queue's consumer. */
export const printJob: SystemActor = { kind: "system", job: "print" };
/** The AI job runner (SS-83): runs queued Magic Polish requests only. */
export const aiJob: SystemActor = { kind: "system", job: "ai" };
/** Someone holding book A's share link (SS-103). */
export const visitorA: VisitorActor = { kind: "visitor", shareLinkId: "link-a" };
/** Someone holding another book's share link. */
export const visitorOther: VisitorActor = { kind: "visitor", shareLinkId: "link-z" };
export const sharedBookA: SharedBookResource = { type: "sharedBook", family: famA, bookId: "book-a", shareLinkId: "link-a", state: "active" };
export const bookAssetByChild = assetOn(bookA, { kind: "child", childProfileId: "child-a" });

/** Book A's live editing room (SS-121), family not on legal hold. */
export function roomOf(book: BookResource, familyOnLegalHold = false): BookRoomResource {
  return { type: "bookRoom", book, familyOnLegalHold };
}
export const roomA = roomOf(bookA);
/** Book A's room while family A is on legal hold (SS-167). */
export const roomAOnHold = roomOf(bookA, true);

/**
 * A sample family A resource for every action, so sweeps over `actions`
 * cover new actions automatically (adding an action without a sample is a
 * type error).
 */
export const samples: { readonly [A in Action]: ResourceFor<A> } = {
  "family.read": familyA,
  "family.listShareLinks": familyA,
  "family.update": familyA,
  "family.delete": familyA,
  "consent.read": familyA,
  "consent.record": familyA,
  "consent.grantSeparate": familyA,
  "address.read": familyA,
  "address.manage": familyA,
  "auditLog.read": familyA,
  "childData.review": familyA,
  "childData.export": familyA,
  "childData.remindWithdrawn": familyA,
  "childData.purgeWithdrawn": familyA,
  "grownUpPin.set": familyA,
  "grownUpPin.unlock": familyA,
  "childProfile.list": familyA,
  "childProfile.create": familyA,
  "childProfile.read": childProfileA,
  "childProfile.update": childProfileA,
  "childProfile.delete": childProfileA,
  "childProfile.signIn": childProfileA,
  "childProfile.setAiLevel": childProfileA,
  "book.list": familyA,
  "book.create": familyA,
  "book.read": bookA,
  "book.update": bookA,
  "book.delete": bookA,
  "book.submitForReview": bookA,
  "book.passTurn": bookA,
  "book.approve": bookA,
  "book.downloadPdf": bookA,
  "book.createShareLink": bookA,
  "book.listShareLinks": bookA,
  "book.revokeShareLink": bookA,
  "book.viewShared": sharedBookA,
  "book.publishToGallery": bookA,
  "book.inviteCoAuthor": bookA,
  "book.removeContributor": bookA,
  "book.addContributor": bookA,
  "book.setMode": bookA,
  "book.useParentPlanner": bookA,
  "page.useParentWritingHelp": coAuthorPage,
  "page.read": childPage,
  "page.create": bookA,
  "page.update": coAuthorPage,
  "page.write": coAuthorPage,
  "page.illustrate": coAuthorPage,
  "page.delete": coAuthorPage,
  "page.reassignCredit": coAuthorPage,
  "page.dictate": coAuthorPage,
  "page.scribe": coAuthorPage,
  "suggestion.create": childPage,
  "suggestion.read": childPage,
  "suggestion.decide": childPage,
  "aiQuota.consume": coAuthorPage,
  "aiAccess.read": coAuthorPage,
  "aiUse.record": coAuthorPage,
  "aiModeration.flag": coAuthorPage,
  "storyText.flag": bookA,
  "storyText.keepForPrivatePrint": bookA,
  "aiVersion.save": coAuthorPage,
  "aiVersion.choose": coAuthorPage,
  "aiVersion.keepOriginal": coAuthorPage,
  "aiVersion.read": childPage,
  "magicPolish.request": coAuthorPage,
  "magicPolish.run": coAuthorPage,
  "magicPolish.cancel": coAuthorPage,
  "bookRoom.join": roomA,
  "bookRoom.edit": roomA,
  "bookRoom.purge": database,
  "asset.read": bookAssetByChild,
  "asset.upload": bookA,
  "asset.delete": bookAssetByChild,
  "asset.moderate": bookAssetByChild,
  "character.list": familyA,
  "character.create": familyA,
  "order.list": familyA,
  "order.create": familyA,
  "order.read": orderA,
  "message.send": msgToParentA,
  "staffQueue.review": staffQueue,
  "staffReview.viewContext": bookA,
  "staffReview.decide": bookA,
  "staffArea.enter": staffQueue,
  "staffView.start": familyA,
  "printJob.render": bookA,
  "database.backup": database,
  "media.purge": database,
  "aiQuota.purgeExpired": database,
  "retention.purgeFamilyData": familyA,
  "retention.warnFamily": familyA,
  "retention.purgeNarration": familyA,
  "retention.purgeSessions": database,
  "retention.purgeStaffAuth": database,
  "retention.deleteAccount": familyA,
  "retention.purgeClosedAccount": familyA,
  "retentionNotice.read": familyA,
  "legalHold.read": familyA,
  "legalHold.list": staffQueue,
  "legalHold.set": familyA,
  "legalHold.clear": familyA,
  "legalHold.expire": familyA,
  "legalHold.purgeRecords": database,
  "retention.purgeDataExports": database,
  "retention.purgeBookPdfs": database,
  "retention.purgeShareLinks": database,
  "retention.deleteEmailContacts": database,
  "retention.purgeWaitlist": database,
};

export interface Retarget {
  /** Replace the owning family's scope (and its consents) everywhere in the resource. */
  readonly family?: (family: FamilyScope) => FamilyScope;
  /** Replace the book a resource belongs to (applied after `family`). */
  readonly book?: (book: BookResource) => BookResource;
}

/** A copy of `resource` with its family and/or book swapped, keeping its type. */
export function retarget<R extends Resource>(resource: R, change: Retarget): R {
  const fam = change.family ?? ((f: FamilyScope) => f);
  const bk = (b: BookResource): BookResource => {
    const moved: BookResource = { ...b, family: fam(b.family) };
    return change.book ? change.book(moved) : moved;
  };
  const r = resource as Resource;
  switch (r.type) {
    case "staffQueue":
    case "database":
      return resource;
    case "book":
      return bk(r) as R;
    case "page":
    case "bookRoom":
      return { ...r, book: bk(r.book) } as R;
    case "asset": {
      const book = r.book === null ? null : bk(r.book);
      return { ...r, book, family: book?.family ?? fam(r.family) } as R;
    }
    default:
      return { ...r, family: fam(r.family) } as R;
  }
}
