import { describe, expect, it } from "vitest";
import { actions, decide, staffViewActions, type Action, type Actor, type DenyReason, type ResourceFor } from "../src";
import {
  admin,
  assetOn,
  backupJob,
  retentionJob,
  printJob,
  aiJob,
  database,
  bookA,
  bookA2,
  bookAUnderReview,
  bookAssetByChild,
  bookIn,
  childA,
  childB,
  childPage,
  childProfileA,
  coAuthorB,
  coAuthorPage,
  famA,
  famANoConsent,
  famB,
  familyA,
  familyANoConsent,
  msgToParentA,
  orderA,
  parentA,
  parentAWithPin,
  parentC,
  roomA,
  roomAOnHold,
  roomOf,
  samples,
  scope,
  sharedBookA,
  siblingA,
  staffQueue,
  staffViewChildA,
  staffViewParentA,
  staffViewParentAWithPin,
  visitorA,
  visitorOther,
} from "./fixtures";

// The authorization matrix. Every action needs at least one allowed and one
// denied case (checked below), and family-scoped actions need a cross-family
// denial. SS-28 gates merges on these tests.

interface Case {
  readonly action: Action;
  readonly actor: Actor;
  readonly resource: unknown;
  readonly expected: true | DenyReason;
  readonly why: string;
}

function c<A extends Action>(action: A, actor: Actor, resource: ResourceFor<A>, expected: true | DenyReason, why: string): Case {
  return { action, actor, resource, expected, why };
}

const familyB = { type: "family", family: famB } as const;
const msgToChildA = { type: "message", family: famA, recipient: { kind: "child", familyId: "fam-a" } } as const;
const msgOutside = { type: "message", family: famA, recipient: { kind: "parent", familyId: "fam-c" } } as const;
const familyAssetByChild = assetOn(null, { kind: "child", childProfileId: "child-a" });

const cases: Case[] = [
  // Family administration: parents of the family only.
  c("family.read", parentA, familyA, true, "parent reads own family"),
  c("family.read", parentC, familyA, "outside_family", "cross-family"),
  c("family.read", childA, familyA, "child_not_allowed", "children don't manage the family"),
  c("family.listShareLinks", parentA, familyA, true, "the family's parent, without the PIN"),
  c("family.listShareLinks", parentC, familyA, "outside_family", "another family's parent never sees when a link was opened"),
  c("family.listShareLinks", childA, familyA, "child_not_allowed", "a child"),
  c("family.update", parentA, familyA, true, "parent"),
  c("family.update", coAuthorB, familyA, "outside_family", "co-author has no family access"),
  c("family.delete", parentAWithPin, familyA, true, "parent with grown-up PIN"),
  c("family.delete", parentA, familyA, "grown_up_pin_required", "PIN not checked"),
  c("family.delete", admin, familyA, "staff_not_allowed", "staff"),
  // SS-165: deleting the whole account works without VPC (a parent can always delete) and never for a child or another family.
  c("family.delete", parentAWithPin, familyANoConsent, true, "parent with grown-up PIN, no VPC"),
  c("family.delete", childA, familyA, "child_not_allowed", "a child can't delete the account"),
  c("family.delete", parentC, familyA, "outside_family", "another family’s parent, even with their own PIN unlocked"),
  c("consent.read", parentA, familyA, true, "parent"),
  c("consent.read", childA, familyA, "child_not_allowed", "child"),
  c("consent.record", parentAWithPin, familyANoConsent, true, "parent records consent before any exists"),
  c("consent.record", parentA, familyA, "grown_up_pin_required", "changing consent needs the grown-up PIN (SS-65)"),
  c("consent.record", childA, familyA, "child_not_allowed", "children never change consent"),
  c("consent.record", parentC, familyA, "outside_family", "cross-family"),
  c("consent.grantSeparate", parentAWithPin, familyA, true, "parent turns a toggle on once VPC is on record"),
  c("consent.grantSeparate", parentA, familyA, "grown_up_pin_required", "turning a toggle on needs the grown-up PIN (SS-65)"),
  c("consent.grantSeparate", parentAWithPin, familyANoConsent, "consent_required", "no separate consent without VPC"),
  // The grown-up PIN itself (SS-65): the parent's own, in their own family.
  c("grownUpPin.set", parentA, familyA, true, "parent sets their PIN (the password is checked in data access)"),
  c("grownUpPin.set", childA, familyA, "child_not_allowed", "a child can't set the grown-up PIN"),
  c("grownUpPin.set", coAuthorB, familyA, "outside_family", "co-author"),
  c("grownUpPin.set", parentC, familyA, "outside_family", "cross-family"),
  c("grownUpPin.unlock", parentA, familyA, true, "parent checks their PIN"),
  c("grownUpPin.unlock", childA, familyA, "child_not_allowed", "a child session can't unlock the gate"),
  c("grownUpPin.unlock", parentC, familyA, "outside_family", "cross-family"),
  c("consent.grantSeparate", childA, familyA, "child_not_allowed", "children never change consent"),
  c("consent.grantSeparate", coAuthorB, familyA, "outside_family", "co-author"),
  c("consent.grantSeparate", parentC, familyA, "outside_family", "cross-family"),
  c("address.read", parentA, familyA, true, "parent"),
  c("address.read", childA, familyA, "child_not_allowed", "addresses belong to the parent account"),
  c("address.manage", parentA, familyA, true, "parent"),
  c("address.manage", parentC, familyA, "outside_family", "cross-family"),
  c("auditLog.read", parentA, familyA, true, "parent reads the family's activity log"),
  c("auditLog.read", admin, familyA, true, "staff support"),
  c("auditLog.read", childA, familyA, "child_not_allowed", "child"),
  c("auditLog.read", parentC, familyA, "outside_family", "cross-family"),

  // Child profiles.
  c("childProfile.list", parentA, familyA, true, "parent"),
  c("childProfile.list", parentC, familyA, "outside_family", "cross-family"),
  c("childProfile.list", childA, familyA, "child_not_allowed", "child"),
  c("childProfile.create", parentAWithPin, familyA, true, "parent with VPC and the grown-up PIN"),
  c("childProfile.create", parentA, familyA, "grown_up_pin_required", "adding a child needs the grown-up PIN (SS-65)"),
  c("childProfile.create", parentAWithPin, familyANoConsent, "consent_required", "no child profile before VPC"),
  c("childProfile.create", parentC, familyA, "outside_family", "cross-family"),
  c("childProfile.read", parentA, childProfileA, true, "parent"),
  c("childProfile.read", childA, childProfileA, true, "child reads own profile"),
  c("childProfile.read", siblingA, childProfileA, "child_not_allowed", "not a sibling's profile"),
  c("childProfile.read", coAuthorB, childProfileA, "outside_family", "co-author never sees profiles"),
  c("childProfile.read", childB, childProfileA, "outside_family", "cross-family child"),
  c("childProfile.signIn", parentA, childProfileA, true, "a child signs in under their own family's parent session"),
  c("childProfile.signIn", parentA, { ...childProfileA, family: famANoConsent }, "consent_required", "no child sign-in before VPC"),
  c("childProfile.signIn", parentC, childProfileA, "outside_family", "cross-family: another family's parent session"),
  c("childProfile.signIn", childA, childProfileA, "child_not_allowed", "a signed-in child can't start a sign-in"),
  c("childProfile.signIn", siblingA, childProfileA, "child_not_allowed", "a child can't sign in as a sibling"),
  c("childProfile.signIn", childB, childProfileA, "outside_family", "cross-family child"),
  c("childProfile.setAiLevel", parentAWithPin, childProfileA, true, "parent with the grown-up PIN changes the AI level"),
  c("childProfile.setAiLevel", parentA, childProfileA, "grown_up_pin_required", "changing the AI level needs the PIN (SS-65)"),
  c("childProfile.setAiLevel", childA, childProfileA, "child_not_allowed", "a child can't change their own AI level"),
  c("childProfile.setAiLevel", parentC, childProfileA, "outside_family", "cross-family"),
  c("childProfile.update", parentA, childProfileA, true, "parent"),
  c("childProfile.update", childA, childProfileA, "child_not_allowed", "child can't edit own profile"),
  c("childProfile.delete", parentAWithPin, childProfileA, true, "parent with the grown-up PIN (SS-66)"),
  c("childProfile.delete", parentA, childProfileA, "grown_up_pin_required", "parent without the grown-up PIN"),
  c("childProfile.delete", childA, childProfileA, "child_not_allowed", "a child can't delete their own profile"),
  c("childProfile.delete", parentC, childProfileA, "outside_family", "cross-family"),

  // Books.
  c("book.list", parentA, familyA, true, "parent"),
  c("book.list", childA, familyA, true, "child sees the family bookshelf"),
  c("book.list", childB, familyA, "outside_family", "cross-family child"),
  c("book.list", admin, familyA, "staff_not_allowed", "staff don't browse families"),
  c("book.create", parentA, familyA, true, "parent"),
  c("book.create", childA, familyA, true, "child"),
  c("book.create", childA, familyANoConsent, "consent_required", "child acts only under VPC"),
  c("book.create", coAuthorB, familyA, "outside_family", "co-author can't start books in another family"),
  c("book.read", parentA, bookA, true, "parent"),
  c("book.read", childA, bookA, true, "contributing child"),
  c("book.read", siblingA, bookA, true, "family bookshelf"),
  c("book.read", coAuthorB, bookA, true, "invited co-author"),
  c("book.read", coAuthorB, bookA2, "outside_family", "co-author not invited to this book"),
  c("book.read", parentC, bookA, "outside_family", "cross-family parent"),
  c("book.read", childB, bookA, "outside_family", "cross-family child"),
  c("book.read", admin, bookA, "staff_not_allowed", "staff outside a review"),
  c("book.read", admin, bookAUnderReview, true, "staff during a review"),
  c("book.read", coAuthorB, bookIn(scope("fam-a", ["vpc"])), "consent_required", "co_authors consent revoked"),
  c("book.update", parentA, bookA, true, "parent"),
  c("book.update", childA, bookA, true, "contributing child"),
  c("book.update", siblingA, bookA, "not_a_contributor", "non-contributing child"),
  c("book.update", coAuthorB, bookA, "co_author_not_allowed", "co-authors work on pages only"),
  c("book.update", parentC, bookA, "outside_family", "cross-family"),
  c("book.delete", parentAWithPin, bookA, true, "parent with the grown-up PIN (SS-230)"),
  c("book.delete", parentA, bookA, "grown_up_pin_required", "parent without the grown-up PIN"),
  c("book.delete", parentC, bookA, "outside_family", "cross-family"),
  c("book.delete", childA, bookA, "child_not_allowed", "child"),
  c("book.delete", coAuthorB, bookA, "co_author_not_allowed", "co-author"),
  c("book.submitForReview", childA, bookA, true, "child sends the book to the parent"),
  c("book.submitForReview", siblingA, bookA, "not_a_contributor", "non-contributing child"),
  c("book.submitForReview", coAuthorB, bookA, "co_author_not_allowed", "co-author"),
  c("book.approve", parentAWithPin, bookA, true, "parent with grown-up PIN"),
  c("book.approve", parentA, bookA, "grown_up_pin_required", "approval gate"),
  c("book.approve", childA, bookA, "child_not_allowed", "child"),
  c("book.approve", coAuthorB, bookA, "co_author_not_allowed", "co-author"),
  // The parent's PDF of an approved book (SS-104).
  c("book.downloadPdf", parentAWithPin, bookA, true, "parent with grown-up PIN"),
  c("book.downloadPdf", parentA, bookA, "grown_up_pin_required", "behind the grown-up PIN"),
  c("book.downloadPdf", childA, bookA, "child_not_allowed", "a child can't download or export"),
  c("book.downloadPdf", coAuthorB, bookA, "co_author_not_allowed", "an invited co-author can't"),
  c("book.downloadPdf", parentC, bookA, "outside_family", "another family's parent"),
  c("book.downloadPdf", printJob, bookA, "system_not_allowed", "the print job renders it, never downloads it"),
  c("book.createShareLink", parentAWithPin, bookA, true, "parent with PIN and share-link consent"),
  c("book.createShareLink", parentA, bookA, "grown_up_pin_required", "approval gate"),
  c("book.createShareLink", parentAWithPin, bookIn(scope("fam-a", ["vpc"])), "consent_required", "no share-link consent"),
  c("book.createShareLink", childA, bookA, "child_not_allowed", "children can't share"),
  c("book.listShareLinks", parentA, bookA, true, "the family's parent, without the PIN"),
  c("book.listShareLinks", childA, bookA, "child_not_allowed", "a child"),
  c("book.listShareLinks", coAuthorB, bookA, "co_author_not_allowed", "an invited co-author"),
  c("book.revokeShareLink", parentA, bookIn(scope("fam-a", [])), true, "stopping a disclosure needs no PIN and no consent"),
  c("book.revokeShareLink", childA, bookA, "child_not_allowed", "a child"),
  c("book.revokeShareLink", parentC, bookA, "outside_family", "another family's parent"),
  c("book.viewShared", visitorA, sharedBookA, true, "the link's holder"),
  c("book.viewShared", visitorOther, sharedBookA, "outside_family", "the holder of another link"),
  c("book.viewShared", visitorA, { ...sharedBookA, state: "expired" }, "share_link_expired", "a link that ran out"),
  c("book.viewShared", visitorA, { ...sharedBookA, state: "revoked" }, "share_link_revoked", "a link turned off"),
  c("book.viewShared", visitorA, { ...sharedBookA, family: scope("fam-a", ["vpc"]) }, "consent_required", "share_links turned off"),
  c("book.viewShared", visitorA, { ...sharedBookA, family: scope("fam-a", ["share_links"]) }, "consent_required", "VPC withdrawn"),
  c("book.read", visitorA, bookA, "visitor_not_allowed", "a link never opens the book itself"),
  c("asset.read", visitorA, bookAssetByChild, "visitor_not_allowed", "nor its files"),
  c("book.publishToGallery", parentAWithPin, bookA, true, "parent with PIN and gallery consent"),
  c("book.publishToGallery", parentAWithPin, bookIn(scope("fam-a", ["vpc", "share_links"])), "consent_required", "no gallery consent"),
  c("book.publishToGallery", childA, bookA, "child_not_allowed", "children can't share publicly"),
  c("book.publishToGallery", coAuthorB, bookA, "co_author_not_allowed", "co-author"),
  c("book.inviteCoAuthor", parentAWithPin, bookA, true, "parent with PIN and co-author consent"),
  c("book.inviteCoAuthor", parentA, bookA, "grown_up_pin_required", "approval gate"),
  c("book.inviteCoAuthor", parentAWithPin, bookIn(scope("fam-a", ["vpc"])), "consent_required", "no co-author consent"),
  c("book.inviteCoAuthor", childA, bookA, "child_not_allowed", "parent-only invites"),
  c("book.inviteCoAuthor", coAuthorB, bookA, "co_author_not_allowed", "co-authors can't invite others"),
  c("book.removeContributor", parentA, bookA, true, "parent"),
  c("book.removeContributor", childA, bookA, "child_not_allowed", "child"),
  c("book.addContributor", parentA, bookA, true, "the family's parent adds a family member"),
  c("book.addContributor", childA, bookA, "child_not_allowed", "children don't choose who works on a book"),
  c("book.addContributor", coAuthorB, bookA, "co_author_not_allowed", "co-authors can't add people"),
  c("book.setMode", parentA, bookA, true, "the family's parent sets the mode"),
  c("book.setMode", childA, bookA, "child_not_allowed", "child"),
  c("book.useParentPlanner", parentA, bookA, true, "the family's parent plans their own book with templates"),
  c("book.useParentPlanner", childA, bookA, "child_not_allowed", "templates are parent mode only"),
  c("book.useParentPlanner", coAuthorB, bookA, "co_author_not_allowed", "an invited co-author doesn't get the parent planner"),
  c("book.useParentPlanner", parentC, bookA, "outside_family", "cross-family"),
  c("book.useParentPlanner", parentA, bookIn(scope("fam-a", [])), "consent_required", "no VPC"),
  c("page.useParentWritingHelp", parentA, childPage, true, "the family's parent asks for writing help on a page"),
  c("page.useParentWritingHelp", childA, childPage, "child_not_allowed", "writing help is for parent sessions only"),
  c("page.useParentWritingHelp", coAuthorB, coAuthorPage, "co_author_not_allowed", "an invited co-author doesn't get parent writing help"),
  c("page.useParentWritingHelp", parentC, childPage, "outside_family", "cross-family"),
  c("page.useParentWritingHelp", admin, childPage, "staff_not_allowed", "staff"),
  c("page.useParentWritingHelp", parentA, { ...childPage, book: { ...bookA, family: scope("fam-a", ["vpc"]) } }, "consent_required", "no ai_features consent"),
  c("page.useParentWritingHelp", parentA, { ...childPage, book: { ...bookA, family: famANoConsent } }, "consent_required", "no VPC"),

  // Pages.
  c("page.read", parentA, childPage, true, "parent"),
  c("page.read", coAuthorB, childPage, true, "co-author reads the invited book"),
  c("page.read", parentC, childPage, "outside_family", "cross-family"),
  c("page.read", admin, childPage, "staff_not_allowed", "staff outside a review"),
  c("page.create", childA, bookA, true, "contributing child"),
  c("page.create", coAuthorB, bookA, true, "co-author"),
  c("page.create", siblingA, bookA, "not_a_contributor", "non-contributing child"),
  c("page.create", coAuthorB, bookA2, "outside_family", "co-author not invited"),
  c("page.update", childA, childPage, true, "child edits own page"),
  c("page.update", parentA, childPage, true, "parent scribes"),
  c("page.update", coAuthorB, coAuthorPage, true, "co-author edits own page"),
  c("page.update", coAuthorB, childPage, "co_author_not_allowed", "suggestions, not overwrites"),
  c("page.update", siblingA, childPage, "not_a_contributor", "non-contributing child"),
  c("page.update", childB, childPage, "outside_family", "cross-family child"),
  // SS-87: roles decide which part of a page a child may change.
  // SS-72: voice typing and scribe mode.
  c("page.dictate", childA, childPage, true, "the writer says the page's words"),
  c("page.dictate", parentA, childPage, true, "the family's parent dictates (scribe mode)"),
  c("page.dictate", childA, { ...childPage, book: { ...childPage.book, childRoles: [{ childProfileId: "child-a", role: "illustrator" }] } }, "role_not_allowed", "an illustrator can't dictate the words"),
  c("page.dictate", siblingA, childPage, "not_a_contributor", "a child not on the book"),
  c("page.dictate", parentC, childPage, "outside_family", "cross-family"),
  c("page.dictate", admin, childPage, "staff_not_allowed", "staff"),
  c("page.dictate", childA, { ...childPage, book: { ...bookA, family: scope("fam-a", ["vpc", "ai_features", "narration"]) } }, "consent_required", "no voice_input consent"),
  c("page.dictate", parentA, { ...childPage, book: { ...bookA, family: scope("fam-a", ["vpc", "ai_features"]) } }, "consent_required", "no voice_input consent, for the parent too"),
  c("page.dictate", childA, { ...childPage, book: { ...bookA, family: famANoConsent } }, "consent_required", "no VPC"),
  c("page.scribe", parentA, childPage, true, "the family's parent writes for a child"),
  c("page.scribe", childA, childPage, "child_not_allowed", "a child doesn't scribe"),
  c("page.scribe", coAuthorB, coAuthorPage, "co_author_not_allowed", "an invited co-author doesn't scribe"),
  c("page.scribe", parentC, childPage, "outside_family", "cross-family"),
  c("page.scribe", admin, childPage, "staff_not_allowed", "staff"),
  c("page.scribe", parentA, { ...childPage, book: { ...bookA, family: famANoConsent } }, "consent_required", "no VPC"),
  c("page.write", childA, childPage, true, "writer changes the words"),
  c("page.illustrate", childA, childPage, true, "illustrator changes the picture"),
  c("page.write", childA, { ...childPage, book: { ...childPage.book, childRoles: [{ childProfileId: "child-a", role: "illustrator" }] } }, "role_not_allowed", "an illustrator can't change the words"),
  c("page.illustrate", childA, { ...childPage, book: { ...childPage.book, childRoles: [{ childProfileId: "child-a", role: "writer" }] } }, "role_not_allowed", "a writer can't change the picture"),
  c("page.write", childA, { ...childPage, book: { ...childPage.book, childRoles: [{ childProfileId: "child-a", role: "editor" }] } }, true, "an editor changes the words"),
  c("page.illustrate", childA, { ...childPage, book: { ...childPage.book, childRoles: [{ childProfileId: "child-a", role: "editor" }] } }, true, "an editor changes the picture"),
  c("page.write", parentA, { ...childPage, book: { ...childPage.book, childRoles: [] } }, true, "the family's parent isn't limited by role"),
  c("page.illustrate", coAuthorB, coAuthorPage, true, "an invited co-author isn't limited by role on their own page"),
  c("page.write", coAuthorB, childPage, "co_author_not_allowed", "suggestions, not overwrites, still apply"),
  c("page.write", siblingA, childPage, "not_a_contributor", "a child not on the book"),
  c("page.illustrate", childB, childPage, "outside_family", "cross-family child"),
  c("page.delete", parentA, childPage, true, "parent"),
  c("page.delete", coAuthorB, childPage, "co_author_not_allowed", "co-author can't delete a child's page"),
  c("page.reassignCredit", parentA, childPage, true, "parent reassigns the page"),
  c("page.reassignCredit", childA, childPage, "child_not_allowed", "child"),
  c("page.reassignCredit", coAuthorB, coAuthorPage, "co_author_not_allowed", "co-author"),
  // SS-89: passing the turn.
  c("book.passTurn", childA, bookA, true, "a contributing child passes the turn"),
  c("book.passTurn", parentA, bookA, true, "the family's parent passes the turn"),
  c("book.passTurn", siblingA, bookA, "not_a_contributor", "a child not on the book can't"),
  c("book.passTurn", parentC, bookA, "outside_family", "another family can't"),
  // SS-90: suggestions, not overwrites.
  c("suggestion.create", coAuthorB, childPage, true, "a co-author suggests on a child's page they can't change"),
  c("suggestion.create", parentA, childPage, true, "the family's parent suggests"),
  c("suggestion.create", childA, childPage, "child_not_allowed", "children don't leave suggestions"),
  c("suggestion.create", parentC, childPage, "outside_family", "another family"),
  c("suggestion.read", childA, childPage, true, "the child reads suggestions on their page"),
  c("suggestion.read", parentC, childPage, "outside_family", "another family"),
  c("suggestion.decide", childA, childPage, true, "the page's own child takes or dismisses"),
  c("suggestion.decide", parentA, childPage, true, "the family's parent may too"),
  c("suggestion.decide", siblingA, childPage, "not_your_page", "a sibling can't decide on another child's page"),
  c("suggestion.decide", coAuthorB, childPage, "co_author_not_allowed", "co-authors only suggest"),

  // Assets (the R2 objects behind them are served only after this check).
  c("asset.read", childA, bookAssetByChild, true, "book asset, family child"),
  c("asset.read", coAuthorB, bookAssetByChild, true, "book asset, invited co-author"),
  c("asset.read", parentC, bookAssetByChild, "outside_family", "cross-family"),
  c("asset.read", childA, familyAssetByChild, true, "child's own family-level asset"),
  c("asset.read", siblingA, familyAssetByChild, "child_not_allowed", "sibling's family-level asset"),
  c("asset.read", coAuthorB, familyAssetByChild, "outside_family", "family-level asset, co-author"),
  c("asset.upload", childA, bookA, true, "contributing child with VPC"),
  c("asset.upload", parentA, bookIn(famANoConsent), "consent_required", "no upload before VPC"),
  c("asset.upload", siblingA, bookA, "not_a_contributor", "non-contributing child"),
  c("asset.upload", parentC, bookA, "outside_family", "cross-family"),
  c("asset.moderate", parentA, bookAssetByChild, true, "parent: moderation after an upload"),
  c("asset.moderate", childA, bookAssetByChild, true, "child: moderation of what they just made"),
  c("asset.moderate", siblingA, bookAssetByChild, "child_not_allowed", "sibling can't run moderation on another child's picture"),
  c("asset.moderate", coAuthorB, bookAssetByChild, "co_author_not_allowed", "co-author can't on a child's picture"),
  c("asset.moderate", parentC, bookAssetByChild, "outside_family", "cross-family"),
  c("asset.delete", parentA, bookAssetByChild, true, "parent"),
  c("asset.delete", childA, bookAssetByChild, true, "child deletes what they made"),
  c("asset.delete", coAuthorB, bookAssetByChild, "co_author_not_allowed", "co-author can't delete a child's drawing"),
  c("asset.delete", parentC, bookAssetByChild, "outside_family", "cross-family"),
  c("asset.delete", childA, familyAssetByChild, true, "child removes their own saved character"),
  c("asset.delete", siblingA, familyAssetByChild, "child_not_allowed", "sibling can't remove another child's character"),
  c("character.list", parentA, familyA, true, "parent sees the family's characters"),
  c("character.list", childA, familyA, true, "child sees the family's characters"),
  c("character.list", parentA, familyANoConsent, "consent_required", "no library before VPC"),
  c("character.list", coAuthorB, familyA, "outside_family", "co-authors don't see the family's library"),
  c("character.list", parentC, familyA, "outside_family", "cross-family"),
  c("character.create", childA, familyA, true, "child saves a character"),
  c("character.create", parentA, familyA, true, "parent saves a character"),
  c("character.create", parentA, familyANoConsent, "consent_required", "no saved drawing before VPC"),
  c("character.create", coAuthorB, familyA, "outside_family", "co-authors can't add to the family's library"),
  c("character.create", childB, familyA, "outside_family", "cross-family child"),

  // Orders: only the parent is ever charged.
  c("order.list", parentA, familyA, true, "parent"),
  c("order.list", childA, familyA, "child_not_allowed", "child"),
  c("order.create", parentAWithPin, familyA, true, "parent with PIN"),
  c("order.create", parentA, familyA, "grown_up_pin_required", "printing needs the approval gate"),
  c("order.create", childA, familyA, "child_not_allowed", "children can't buy"),
  c("order.create", coAuthorB, familyA, "outside_family", "co-authors aren't charged"),
  c("order.create", parentC, familyB, "outside_family", "cross-family"),
  c("order.read", parentA, orderA, true, "parent"),
  c("order.read", childA, orderA, "child_not_allowed", "child"),
  c("order.read", parentC, orderA, "outside_family", "cross-family"),

  // Messaging stays closed around children.
  c("message.send", parentA, msgToParentA, true, "parent to another parent of the family"),
  c("message.send", parentA, msgToChildA, "messaging_not_allowed", "no direct messages to a child"),
  c("message.send", parentA, msgOutside, "messaging_not_allowed", "outside the family"),
  c("message.send", childA, msgToParentA, "child_not_allowed", "children message no one"),
  c("message.send", childA, msgOutside, "child_not_allowed", "children message no one outside the family"),
  c("message.send", coAuthorB, msgToChildA, "messaging_not_allowed", "no chat between co-authors and children"),

  // Staff queue.
  c("staffQueue.review", admin, staffQueue, true, "staff"),
  c("staffQueue.review", parentA, staffQueue, "staff_not_allowed", "parent"),
  c("staffQueue.review", childA, staffQueue, "staff_not_allowed", "child"),
  c("staffQueue.review", backupJob, staffQueue, "system_not_allowed", "a job is not staff"),

  // The review queue's context and decisions (SS-110).
  c("staffReview.viewContext", admin, bookAUnderReview, true, "staff, book in the queue"),
  c("staffReview.viewContext", admin, bookA, "staff_not_allowed", "staff, book not in the queue"),
  c("staffReview.viewContext", parentAWithPin, bookAUnderReview, "staff_not_allowed", "the family's own parent can't open the reviewer view"),
  c("staffReview.viewContext", childA, bookAUnderReview, "child_not_allowed", "child"),
  c("staffReview.decide", admin, bookAUnderReview, true, "staff, book in the queue"),
  c("staffReview.decide", admin, bookA, "staff_not_allowed", "staff, book not in the queue"),
  c("staffReview.decide", parentAWithPin, bookAUnderReview, "staff_not_allowed", "a parent can't clear a flag, even with the PIN"),
  c("staffReview.decide", childA, bookAUnderReview, "child_not_allowed", "child"),
  c("staffReview.decide", coAuthorB, bookAUnderReview, "co_author_not_allowed", "co-author"),
  c("staffReview.decide", retentionJob, bookAUnderReview, "system_not_allowed", "no job decides a review"),
  // SS-171: the staff admin surface. Staff only.
  c("staffArea.enter", admin, staffQueue, true, "a verified staff member"),
  c("staffArea.enter", parentAWithPin, staffQueue, "staff_only", "a parent, even with the grown-up PIN"),
  c("staffArea.enter", parentC, staffQueue, "staff_only", "a parent of another family"),
  c("staffArea.enter", childA, staffQueue, "staff_only", "a child"),
  c("staffArea.enter", retentionJob, staffQueue, "system_not_allowed", "a job is not staff"),

  // The god view (SS-190): staff start it; the view itself is view-only.
  c("staffView.start", admin, familyA, true, "a verified staff member"),
  c("staffView.start", parentAWithPin, familyA, "staff_only", "the family's own parent"),
  c("staffView.start", childA, familyA, "staff_only", "a child"),
  c("staffView.start", staffViewParentA, familyA, "view_only", "a view can't start another view"),
  c("staffView.start", retentionJob, familyA, "system_not_allowed", "a job"),
  c("book.read", staffViewParentA, bookA, true, "viewing as the parent reads what the parent reads"),
  c("page.read", staffViewChildA, childPage, true, "viewing as the child reads the child's page"),
  c("page.write", staffViewChildA, childPage, "view_only", "the view never writes, even as the page's writer"),
  c("book.approve", staffViewParentAWithPin, bookA, "view_only", "the view never approves, PIN flag or not"),
  c("childData.export", staffViewParentAWithPin, familyA, "view_only", "the view never downloads the children's data"),
  c("bookRoom.join", staffViewParentA, roomA, "view_only", "the view never joins live editing"),
  c("aiAccess.read", staffViewChildA, childPage, "view_only", "the view never starts an AI call"),
  c("book.read", staffViewParentA, bookIn(famB, { bookId: "book-b", contributors: [], childRoles: [] }), "outside_family", "cross-family: only the viewed family"),
  c("childProfile.list", staffViewChildA, familyA, "child_not_allowed", "viewing as a child sees only what the child sees"),

  // The privacy dashboard (SS-66).
  c("childData.review", parentA, familyA, true, "parent, no PIN needed to look"),
  c("childData.review", childA, familyA, "child_not_allowed", "a child"),
  c("childData.review", parentC, familyA, "outside_family", "cross-family"),
  c("childData.review", admin, familyA, "staff_not_allowed", "staff"),

  // Export and the withdrawal deletion (SS-66).
  c("childData.export", parentAWithPin, familyA, true, "parent with the grown-up PIN"),
  c("childData.export", parentAWithPin, familyANoConsent, true, "parent after a withdrawal (the 30 days)"),
  c("childData.export", parentA, familyA, "grown_up_pin_required", "parent without the PIN"),
  c("childData.export", childA, familyA, "child_not_allowed", "a child"),
  c("childData.purgeWithdrawn", retentionJob, familyANoConsent, true, "the retention job, family without VPC"),
  c("childData.purgeWithdrawn", retentionJob, familyA, "consent_granted", "the retention job, family has VPC again"),
  c("childData.purgeWithdrawn", backupJob, familyANoConsent, "system_not_allowed", "the backup job"),
  c("childData.purgeWithdrawn", parentAWithPin, familyANoConsent, "system_only", "a parent can't trigger it"),
  c("childData.remindWithdrawn", retentionJob, familyANoConsent, true, "the retention job, family without VPC"),
  c("childData.remindWithdrawn", retentionJob, familyA, "consent_granted", "the retention job, family has VPC again"),
  c("childData.remindWithdrawn", admin, familyANoConsent, "system_only", "staff"),

  // The media deletion queue (SS-66): the retention job only.
  c("media.purge", retentionJob, database, true, "the nightly retention job"),
  c("media.purge", backupJob, database, "system_not_allowed", "the backup job"),
  c("media.purge", parentAWithPin, database, "system_only", "a parent"),
  c("media.purge", admin, database, "system_only", "staff"),

  // AI rate-limit quota (SS-34): whoever may change the page, with VPC and ai_features.
  c("aiQuota.consume", childA, childPage, true, "child's AI call on their own page"),
  c("aiQuota.consume", parentA, childPage, true, "parent helps on the page"),
  c("aiQuota.consume", siblingA, childPage, "not_a_contributor", "non-contributing child"),
  c("aiQuota.consume", childB, childPage, "outside_family", "cross-family child"),
  c("aiQuota.consume", retentionJob, childPage, "system_not_allowed", "the retention job"),
  c("aiAccess.read", childA, childPage, true, "child's AI level for their own page"),
  c("aiAccess.read", parentA, childPage, true, "parent helps on the page"),
  c("aiAccess.read", siblingA, childPage, "not_a_contributor", "non-contributing child"),
  c("aiAccess.read", childB, childPage, "outside_family", "cross-family child"),
  c("aiAccess.read", parentC, childPage, "outside_family", "cross-family parent"),
  c("aiAccess.read", admin, childPage, "staff_not_allowed", "staff"),
  c("aiAccess.read", retentionJob, childPage, "system_not_allowed", "the retention job"),
  c("aiAccess.read", childA, { ...childPage, book: { ...bookA, family: scope("fam-a", ["vpc"]) } }, "consent_required", "no ai_features consent"),
  c("aiAccess.read", parentA, { ...childPage, book: { ...bookA, family: famANoConsent } }, "consent_required", "no VPC"),
  c("aiUse.record", childA, childPage, true, "child's AI call on their own page is logged"),
  c("aiUse.record", parentA, childPage, true, "parent helps on the page"),
  c("aiUse.record", siblingA, childPage, "not_a_contributor", "non-contributing child"),
  c("aiUse.record", childB, childPage, "outside_family", "cross-family child"),
  c("aiUse.record", parentC, childPage, "outside_family", "cross-family parent"),
  c("aiUse.record", admin, childPage, "staff_not_allowed", "staff"),
  c("aiUse.record", retentionJob, childPage, "system_not_allowed", "the retention job"),
  c("aiUse.record", childA, { ...childPage, book: { ...bookA, family: scope("fam-a", ["vpc"]) } }, "consent_required", "no ai_features consent"),
  c("aiUse.record", parentA, { ...childPage, book: { ...bookA, family: famANoConsent } }, "consent_required", "no VPC"),
  c("aiModeration.flag", childA, childPage, true, "flag on AI output for the child's own page"),
  c("aiModeration.flag", parentA, childPage, true, "parent helps on the page"),
  c("aiModeration.flag", siblingA, childPage, "not_a_contributor", "non-contributing child"),
  c("aiModeration.flag", childB, childPage, "outside_family", "cross-family child"),
  c("aiModeration.flag", parentC, childPage, "outside_family", "cross-family parent"),
  c("aiModeration.flag", admin, childPage, "staff_not_allowed", "staff"),
  c("aiModeration.flag", retentionJob, childPage, "system_not_allowed", "the retention job"),
  c("aiModeration.flag", childA, { ...childPage, book: { ...bookA, family: scope("fam-a", ["vpc"]) } }, "consent_required", "no ai_features consent"),
  c("storyText.flag", childA, bookA, true, "flag on the contributing child's own story text"),
  c("storyText.flag", parentA, bookA, true, "the family's parent saves or approves"),
  c("storyText.flag", coAuthorB, bookA, true, "an invited co-author's page text or suggestion"),
  c("storyText.flag", siblingA, bookA, "not_a_contributor", "non-contributing child"),
  c("storyText.flag", coAuthorB, bookA2, "outside_family", "co-author not invited to this book"),
  c("storyText.flag", childB, bookA, "outside_family", "cross-family child"),
  c("storyText.flag", parentC, bookA, "outside_family", "cross-family parent"),
  c("storyText.flag", admin, bookA, "staff_not_allowed", "staff"),
  c("storyText.flag", retentionJob, bookA, "system_not_allowed", "the retention job"),
  c("storyText.flag", parentA, { ...bookA, family: famANoConsent }, "consent_required", "no VPC"),
  // Keeping a personal-info flag for a private print (SS-173): the family's
  // parent behind the grown-up PIN only. Which flags lives in reviewRules.ts.
  c("storyText.keepForPrivatePrint", parentAWithPin, bookA, true, "parent with grown-up PIN"),
  c("storyText.keepForPrivatePrint", parentA, bookA, "grown_up_pin_required", "approval gate"),
  c("storyText.keepForPrivatePrint", childA, bookA, "child_not_allowed", "child"),
  c("storyText.keepForPrivatePrint", coAuthorB, bookA, "co_author_not_allowed", "co-author"),
  c("storyText.keepForPrivatePrint", parentC, bookA, "outside_family", "cross-family parent"),
  c("storyText.keepForPrivatePrint", childB, bookA, "outside_family", "cross-family child"),
  c("storyText.keepForPrivatePrint", admin, bookA, "staff_not_allowed", "staff"),
  c("storyText.keepForPrivatePrint", retentionJob, bookA, "system_not_allowed", "the retention job"),
  // AI versions of the picture (SS-86): saving and choosing need VPC and
  // ai_features; undo needs only VPC, so it works after AI is turned off.
  c("aiVersion.save", childA, childPage, true, "Magic Polish output saved next to the child's original"),
  c("aiVersion.save", parentA, childPage, true, "parent helps on the page"),
  c("aiVersion.save", siblingA, childPage, "not_a_contributor", "non-contributing child"),
  c("aiVersion.save", childB, childPage, "outside_family", "cross-family child"),
  c("aiVersion.save", parentC, childPage, "outside_family", "cross-family parent"),
  c("aiVersion.save", admin, childPage, "staff_not_allowed", "staff"),
  c("aiVersion.save", retentionJob, childPage, "system_not_allowed", "the retention job"),
  c("aiVersion.save", childA, { ...childPage, book: { ...bookA, family: scope("fam-a", ["vpc"]) } }, "consent_required", "no ai_features consent"),

  // Magic Polish (SS-83): asking, as aiVersion.save; running, the AI job only.
  c("magicPolish.request", childA, childPage, true, "the child asks for Magic Polish on their own page"),
  c("magicPolish.request", parentA, childPage, true, "parent helps on the page"),
  c("magicPolish.request", siblingA, childPage, "not_a_contributor", "non-contributing child"),
  c("magicPolish.request", childB, childPage, "outside_family", "cross-family child"),
  c("magicPolish.request", parentC, childPage, "outside_family", "cross-family parent"),
  c("magicPolish.request", admin, childPage, "staff_not_allowed", "staff"),
  c("magicPolish.request", aiJob, childPage, "system_not_allowed", "the AI job never asks by itself"),
  c("magicPolish.request", childA, { ...childPage, book: { ...bookA, family: scope("fam-a", ["vpc"]) } }, "consent_required", "no ai_features consent"),
  c("magicPolish.run", aiJob, childPage, true, "the AI job, family with VPC and ai_features"),
  c("magicPolish.run", aiJob, { ...childPage, book: { ...bookA, family: scope("fam-a", ["vpc"]) } }, "consent_required", "the AI job, ai_features withdrawn"),
  c("magicPolish.run", aiJob, { ...childPage, book: { ...bookA, family: scope("fam-a", ["ai_features"]) } }, "consent_required", "the AI job, VPC withdrawn"),
  c("magicPolish.run", printJob, childPage, "system_not_allowed", "the print job can't run AI"),
  c("magicPolish.run", retentionJob, childPage, "system_not_allowed", "the retention job can't run AI"),
  c("magicPolish.run", parentAWithPin, childPage, "system_only", "a parent, even with the PIN"),
  c("magicPolish.run", childA, childPage, "system_only", "a child"),
  c("magicPolish.run", admin, childPage, "system_only", "staff"),
  c("magicPolish.cancel", aiJob, childPage, true, "the AI job closes a request it may not run"),
  c("magicPolish.cancel", aiJob, { ...childPage, book: { ...bookA, family: scope("fam-a", []) } }, true, "even after consent is withdrawn: it processes no child data"),
  c("magicPolish.cancel", printJob, childPage, "system_not_allowed", "the print job"),
  c("magicPolish.cancel", parentAWithPin, childPage, "system_only", "a parent"),
  c("magicPolish.cancel", childA, childPage, "system_only", "a child"),
  c("aiVersion.save", aiJob, childPage, "system_not_allowed", "the AI job saves only through magicPolish.run"),
  c("book.read", aiJob, bookA, "system_not_allowed", "the AI job reads only through magicPolish.run"),
  c("aiVersion.save", parentA, { ...childPage, book: { ...bookA, family: famANoConsent } }, "consent_required", "no VPC"),
  c("aiVersion.choose", childA, childPage, true, "child puts an AI version in the book"),
  c("aiVersion.choose", parentA, childPage, true, "parent helps on the page"),
  c("aiVersion.choose", siblingA, childPage, "not_a_contributor", "non-contributing child"),
  // SS-87: AI versions change the picture, so a writer-only child can't make, choose or drop them.
  c("aiVersion.save", childA, { ...childPage, book: { ...childPage.book, childRoles: [{ childProfileId: "child-a", role: "writer" }] } }, "role_not_allowed", "a writer can't make AI versions of the picture"),
  c("aiVersion.choose", childA, { ...childPage, book: { ...childPage.book, childRoles: [{ childProfileId: "child-a", role: "writer" }] } }, "role_not_allowed", "a writer can't choose the picture"),
  c("aiVersion.keepOriginal", childA, { ...childPage, book: { ...childPage.book, childRoles: [{ childProfileId: "child-a", role: "writer" }] } }, "role_not_allowed", "a writer can't change which picture is shown"),
  c("aiVersion.choose", parentA, { ...childPage, book: { ...childPage.book, childRoles: [{ childProfileId: "child-a", role: "writer" }] } }, true, "the family's parent isn't limited by role"),
  c("aiVersion.choose", childB, childPage, "outside_family", "cross-family child"),
  c("aiVersion.choose", parentC, childPage, "outside_family", "cross-family parent"),
  c("aiVersion.choose", childA, { ...childPage, book: { ...bookA, family: scope("fam-a", ["vpc"]) } }, "consent_required", "no ai_features consent"),
  c("aiVersion.choose", parentA, { ...childPage, book: { ...bookA, family: famANoConsent } }, "consent_required", "no VPC"),
  c("aiVersion.keepOriginal", childA, childPage, true, "one-tap undo back to the child's drawing"),
  c("aiVersion.keepOriginal", parentA, childPage, true, "parent undoes on the page"),
  c("aiVersion.keepOriginal", childA, { ...childPage, book: { ...bookA, family: scope("fam-a", ["vpc"]) } }, true, "undo still works with the AI helpers turned off"),
  c("aiVersion.keepOriginal", siblingA, childPage, "not_a_contributor", "non-contributing child"),
  c("aiVersion.keepOriginal", childB, childPage, "outside_family", "cross-family child"),
  c("aiVersion.keepOriginal", parentC, childPage, "outside_family", "cross-family parent"),
  c("aiVersion.keepOriginal", admin, childPage, "staff_not_allowed", "staff"),
  c("aiVersion.keepOriginal", parentA, { ...childPage, book: { ...bookA, family: famANoConsent } }, "consent_required", "no VPC"),
  c("aiVersion.read", childA, childPage, true, "child sees the versions of their own page"),
  c("aiVersion.read", siblingA, childPage, true, "the family bookshelf"),
  c("aiVersion.read", parentA, { ...childPage, book: { ...bookA, family: scope("fam-a", ["vpc"]) } }, true, "readable with the AI helpers turned off"),
  c("aiVersion.read", childB, childPage, "outside_family", "cross-family child"),
  c("aiVersion.read", parentC, childPage, "outside_family", "cross-family parent"),
  c("aiVersion.read", admin, childPage, "staff_not_allowed", "staff, no review open"),
  c("aiVersion.read", retentionJob, childPage, "system_not_allowed", "the retention job"),
  c("aiQuota.purgeExpired", retentionJob, database, true, "the nightly retention job"),
  c("aiQuota.purgeExpired", backupJob, database, "system_not_allowed", "the backup job"),
  c("aiQuota.purgeExpired", parentAWithPin, database, "system_only", "a parent"),
  c("database.backup", retentionJob, database, "system_not_allowed", "the retention job can't export the database"),

  // The retention schedule (SS-115): the retention job only, whatever the family's consents.
  c("retention.purgeFamilyData", retentionJob, familyA, true, "the retention job, family with every consent"),
  c("retention.purgeFamilyData", retentionJob, familyANoConsent, true, "the retention job, family without VPC"),
  c("retention.purgeFamilyData", backupJob, familyA, "system_not_allowed", "the backup job"),
  c("retention.purgeFamilyData", parentAWithPin, familyA, "system_only", "a parent can't trigger it"),
  c("retention.purgeFamilyData", admin, familyA, "system_only", "staff"),
  c("retention.warnFamily", retentionJob, familyA, true, "the retention job"),
  c("retention.warnFamily", backupJob, familyA, "system_not_allowed", "the backup job"),
  c("retention.warnFamily", parentAWithPin, familyA, "system_only", "a parent"),
  c("retention.purgeNarration", retentionJob, familyANoConsent, true, "the retention job, narration off"),
  c("retention.purgeNarration", retentionJob, familyA, "consent_granted", "the retention job, narration still on"),
  c("retention.purgeNarration", backupJob, familyANoConsent, "system_not_allowed", "the backup job"),
  c("retention.purgeNarration", parentAWithPin, familyANoConsent, "system_only", "a parent"),
  c("retention.purgeSessions", retentionJob, database, true, "the nightly retention job"),
  c("retention.purgeSessions", backupJob, database, "system_not_allowed", "the backup job"),
  c("retention.purgeSessions", parentAWithPin, database, "system_only", "a parent"),
  // SS-171: staff sign-in records, the retention job only.
  c("retention.purgeStaffAuth", retentionJob, database, true, "the nightly retention job"),
  // SS-165: the account-deletion actions of the retention job.
  c("retention.deleteAccount", retentionJob, familyA, true, "the retention job finishes a held or failed request"),
  c("retention.deleteAccount", retentionJob, familyANoConsent, true, "whatever the family's consents"),
  c("retention.deleteAccount", backupJob, familyA, "system_not_allowed", "the backup job"),
  c("retention.deleteAccount", parentAWithPin, familyA, "system_only", "a parent asks with family.delete instead"),
  c("retention.deleteAccount", admin, familyA, "system_only", "staff"),
  c("retention.purgeClosedAccount", retentionJob, familyA, true, "the retention job"),
  c("retention.purgeClosedAccount", backupJob, familyA, "system_not_allowed", "the backup job"),
  c("retention.purgeClosedAccount", admin, familyA, "system_only", "staff can't delete the kept records"),
  c("retention.purgeClosedAccount", parentAWithPin, familyA, "system_only", "a parent"),
  c("retention.purgeStaffAuth", backupJob, database, "system_not_allowed", "the backup job"),
  c("retention.purgeStaffAuth", admin, database, "system_only", "staff can't delete the staff audit trail"),
  c("retention.purgeStaffAuth", parentAWithPin, database, "system_only", "a parent"),
  c("retentionNotice.read", parentA, familyA, true, "parent, no PIN needed"),
  c("retentionNotice.read", parentA, familyANoConsent, true, "parent, before or after consent"),
  c("retentionNotice.read", childA, familyA, "child_not_allowed", "a child"),
  c("retentionNotice.read", retentionJob, familyA, "system_not_allowed", "the retention job reads no dashboard"),
  c("childProfile.delete", retentionJob, childProfileA, "system_not_allowed", "the retention job can't use parent actions"),

  // Legal holds (SS-167): staff only; the retention job ends expired ones.
  c("legalHold.set", admin, familyA, true, "staff put a family on hold"),
  c("legalHold.set", admin, familyANoConsent, true, "staff, on a family that withdrew consent"),
  c("legalHold.set", parentAWithPin, familyA, "staff_only", "the family's own parent, even with the PIN"),
  c("legalHold.set", childA, familyA, "staff_only", "a child of the family"),
  c("legalHold.set", parentC, familyA, "staff_only", "a parent of another family"),
  c("legalHold.set", retentionJob, familyA, "system_not_allowed", "the retention job can't set a hold"),
  c("legalHold.set", backupJob, familyA, "system_not_allowed", "the backup job"),
  c("legalHold.clear", admin, familyA, true, "staff end a hold"),
  c("legalHold.clear", parentAWithPin, familyA, "staff_only", "the family's own parent can't lift a hold"),
  c("legalHold.clear", childA, familyA, "staff_only", "a child"),
  c("legalHold.clear", retentionJob, familyA, "system_not_allowed", "the retention job only expires holds"),
  c("legalHold.read", admin, familyA, true, "staff see the family's holds"),
  c("legalHold.read", parentA, familyA, "staff_only", "a parent never learns of a hold"),
  c("legalHold.read", childA, familyA, "staff_only", "a child"),
  c("legalHold.list", admin, staffQueue, true, "staff review every active hold"),
  c("legalHold.list", parentAWithPin, staffQueue, "staff_only", "a parent"),
  c("legalHold.list", retentionJob, staffQueue, "system_not_allowed", "the retention job"),
  c("legalHold.expire", retentionJob, familyA, true, "the retention job ends expired holds"),
  c("legalHold.expire", retentionJob, familyANoConsent, true, "whatever the family's consents"),
  c("legalHold.expire", admin, familyA, "system_only", "staff clear holds with legalHold.clear instead"),
  c("legalHold.expire", parentAWithPin, familyA, "system_only", "a parent"),
  c("legalHold.expire", backupJob, familyA, "system_not_allowed", "the backup job"),
  c("legalHold.purgeRecords", retentionJob, database, true, "the retention job"),
  c("legalHold.purgeRecords", admin, database, "system_only", "staff can't delete hold records"),
  c("legalHold.purgeRecords", backupJob, database, "system_not_allowed", "the backup job"),
  // The live editing room (SS-121).
  c("bookRoom.join", parentA, roomA, true, "parent of the family"),
  c("bookRoom.join", siblingA, roomA, true, "a sibling reads the family bookshelf live"),
  c("bookRoom.join", coAuthorB, roomA, true, "invited co-author"),
  c("bookRoom.join", parentA, roomAOnHold, "legal_hold", "family on legal hold: live editing closed"),
  c("bookRoom.join", childA, roomAOnHold, "legal_hold", "child, family on legal hold"),
  c("bookRoom.join", parentA, roomOf(bookIn(famANoConsent)), "consent_required", "no VPC: nothing processed live"),
  c("bookRoom.join", admin, roomOf(bookIn(famA, { underStaffReview: true })), "staff_not_allowed", "staff review the book elsewhere"),
  c("bookRoom.join", parentC, roomA, "outside_family", "cross-family"),
  c("bookRoom.join", childB, roomA, "outside_family", "another family's child"),
  c("bookRoom.edit", childA, roomA, true, "contributing child"),
  c("bookRoom.edit", coAuthorB, roomA, true, "invited co-author"),
  c("bookRoom.edit", siblingA, roomA, "not_a_contributor", "sibling only watches"),
  c("bookRoom.edit", childA, roomAOnHold, "legal_hold", "legal hold"),
  c("bookRoom.edit", parentC, roomA, "outside_family", "cross-family"),
  c("bookRoom.edit", retentionJob, roomA, "system_not_allowed", "jobs never edit"),
  c("bookRoom.purge", retentionJob, database, true, "the retention job"),
  c("bookRoom.purge", parentAWithPin, database, "system_only", "a parent"),
  c("bookRoom.purge", admin, database, "system_only", "staff"),
  c("bookRoom.purge", backupJob, database, "system_not_allowed", "the backup job"),
  c("retention.purgeDataExports", retentionJob, database, true, "the retention job"),
  c("retention.purgeDataExports", parentAWithPin, database, "system_only", "a parent, even with the PIN"),
  c("retention.purgeDataExports", admin, database, "system_only", "staff"),
  c("retention.purgeDataExports", backupJob, database, "system_not_allowed", "the backup job"),
  c("retention.purgeBookPdfs", retentionJob, database, true, "the retention job"),
  c("retention.purgeBookPdfs", parentAWithPin, database, "system_only", "a parent, even with the PIN"),
  c("retention.purgeBookPdfs", admin, database, "system_only", "staff"),
  c("retention.purgeBookPdfs", printJob, database, "system_not_allowed", "the print job"),
  c("retention.purgeShareLinks", retentionJob, database, true, "the retention job"),
  c("retention.purgeShareLinks", parentAWithPin, database, "system_only", "a parent, even with the PIN"),
  c("retention.purgeShareLinks", printJob, database, "system_not_allowed", "the print job"),
  c("retention.deleteEmailContacts", retentionJob, database, true, "the retention job"),
  c("retention.deleteEmailContacts", parentAWithPin, database, "system_only", "a parent, even with the PIN"),
  c("retention.deleteEmailContacts", admin, database, "system_only", "staff"),
  c("retention.deleteEmailContacts", backupJob, database, "system_not_allowed", "the backup job"),
  c("retention.deleteEmailContacts", printJob, database, "system_not_allowed", "the print job"),
  // The waitlist (SS-45): only the retention job deletes addresses, and no action reads the list.
  c("retention.purgeWaitlist", retentionJob, database, true, "the retention job"),
  c("retention.purgeWaitlist", parentAWithPin, database, "system_only", "a parent, even with the PIN"),
  c("retention.purgeWaitlist", admin, database, "system_only", "staff"),
  c("retention.purgeWaitlist", backupJob, database, "system_not_allowed", "the backup job"),
  c("retention.purgeWaitlist", printJob, database, "system_not_allowed", "the print job"),

  // Print rendering (SS-97): the print job only, and only while the family has VPC.
  c("printJob.render", printJob, bookA, true, "the print job, family with VPC"),
  c("printJob.render", printJob, bookIn(famANoConsent), "consent_required", "the print job, family without VPC (consent withdrawn)"),
  c("printJob.render", retentionJob, bookA, "system_not_allowed", "the retention job can't render"),
  c("printJob.render", backupJob, bookA, "system_not_allowed", "the backup job can't render"),
  c("printJob.render", parentAWithPin, bookA, "system_only", "a parent, even with the PIN"),
  c("printJob.render", childA, bookA, "system_only", "a child"),
  c("printJob.render", admin, bookAUnderReview, "system_only", "staff, even on a book under review"),
  c("book.read", printJob, bookA, "system_not_allowed", "the print job reads only through printJob.render"),
  c("media.purge", printJob, database, "system_not_allowed", "the print job can't purge media"),
  // The nightly database backup (SS-35): the backup job only.
  c("database.backup", backupJob, database, true, "the nightly backup job"),
  c("database.backup", admin, database, "system_only", "staff can't export the database through the app"),
  c("database.backup", parentAWithPin, database, "system_only", "a parent, even with the PIN"),
  c("database.backup", childA, database, "system_only", "a child"),
  // The backup job is confined to its one action, whatever the resource.
  c("book.read", backupJob, bookA, "system_not_allowed", "a job can't read a family's book"),
  c("family.delete", backupJob, familyA, "system_not_allowed", "a job can't delete a family through the policy"),
  c("childProfile.read", backupJob, childProfileA, "system_not_allowed", "a job can't read a child profile"),
];

function label(actor: Actor): string {
  switch (actor.kind) {
    case "parent":
      return `parent ${actor.parentUserId}`;
    case "child":
      return `child ${actor.childProfileId}`;
    case "admin":
      return `admin ${actor.staffId}`;
    case "system":
      return `system job ${actor.job}`;
    case "visitor":
      return `visitor with ${actor.shareLinkId}`;
  }
}

describe("authorization matrix", () => {
  it.each(cases.map((k) => [`${k.action}: ${label(k.actor)} (${k.why})`, k] as const))("%s", (_name, k) => {
    const decision = decide(k.actor, k.action, k.resource as never);
    if (k.expected === true) {
      expect(decision).toEqual({ allowed: true });
    } else {
      expect(decision).toEqual({ allowed: false, reason: k.expected });
    }
  });

  it("has an allowed and a denied case for every action", () => {
    const missing = actions.filter(
      (action) =>
        !cases.some((k) => k.action === action && k.expected === true) ||
        !cases.some((k) => k.action === action && k.expected !== true),
    );
    expect(missing).toEqual([]);
  });

  // Not family-scoped: the staff queue, the whole-database backup (SS-35) the media deletion queue (SS-66) and the AI rate-limit purge (SS-34).
  // The withdrawal-deletion actions (SS-66) are family-scoped but job-only:
  // every person, other families included, gets system_only (checked below).
  const jobOnly: readonly Action[] = [
    "childData.remindWithdrawn",
    "childData.purgeWithdrawn",
    "retention.purgeFamilyData",
    "retention.warnFamily",
    "retention.purgeNarration",
    "legalHold.expire",
    "retention.deleteAccount",
    "retention.purgeClosedAccount",
    "printJob.render",
    "magicPolish.run",
    "magicPolish.cancel",
  ];
  // Legal holds (SS-167): family-scoped but staff-only, so other families get staff_only too.
  const staffOnly: readonly Action[] = ["legalHold.read", "legalHold.set", "legalHold.clear", "staffView.start"];
  const notFamilyScoped: readonly Action[] = ["staffQueue.review", "database.backup", "media.purge", "aiQuota.purgeExpired", "retention.purgeSessions", "retention.purgeStaffAuth", "staffArea.enter", "legalHold.list", "legalHold.purgeRecords", "retention.purgeDataExports", "retention.purgeBookPdfs", "retention.purgeShareLinks", "retention.deleteEmailContacts", "retention.purgeWaitlist", "bookRoom.purge"];
  const familyScoped = actions.filter((a) => !notFamilyScoped.includes(a) && !jobOnly.includes(a) && !staffOnly.includes(a));

  // The god view (SS-190): every action outside staffViewActions is denied
  // view_only, whatever the viewed person could do; the rest are decided as
  // that person without the grown-up PIN.
  it.each(actions)("%s: a staff view is view-only and decided as the viewed person", (action) => {
    const sample = samples[action] as never;
    for (const [view, person] of [
      [staffViewParentAWithPin, parentA],
      [staffViewChildA, childA],
    ] as const) {
      const decision = decide(view, action, sample);
      if (!staffViewActions.includes(action)) {
        expect(decision).toEqual({ allowed: false, reason: "view_only" });
      } else {
        expect(decision).toEqual(decide(person, action, sample));
      }
    }
  });

  it.each(staffOnly)("%s: denies every parent and child, another family's included (staff_only)", (action) => {
    for (const actor of [parentA, parentAWithPin, childA, parentC, childB]) {
      expect(decide(actor, action, samples[action] as never)).toEqual({ allowed: false, reason: "staff_only" });
    }
  });

  it.each(jobOnly)("%s: denies another family's parent and child (system_only)", (action) => {
    expect(decide(parentC, action, samples[action] as never)).toEqual({ allowed: false, reason: "system_only" });
    expect(decide(childB, action, samples[action] as never)).toEqual({ allowed: false, reason: "system_only" });
  });

  it.each(familyScoped)("%s: denies a parent of another family (with grown-up PIN)", (action) => {
    const expected = action === "message.send" ? "messaging_not_allowed" : "outside_family";
    expect(decide(parentC, action, samples[action] as never)).toEqual({ allowed: false, reason: expected });
  });

  it.each(familyScoped)("%s: denies a child of another family", (action) => {
    const expected = action === "message.send" ? "messaging_not_allowed" : "outside_family";
    expect(decide(childB, action, samples[action] as never)).toEqual({ allowed: false, reason: expected });
  });

  it.each(familyScoped)("%s: denies a co-author on a book they weren't invited to", (action) => {
    // Re-point book-scoped samples at bookA2, which has no co-author.
    const sample = samples[action];
    const retarget = (r: unknown): unknown => {
      if (typeof r !== "object" || r === null) return r;
      const res = r as { type: string; book?: unknown };
      if (res.type === "book") return bookA2;
      if ((res.type === "page" || res.type === "asset" || res.type === "bookRoom") && res.book) return { ...res, book: bookA2 };
      return r;
    };
    const decision = decide(coAuthorB, action, retarget(sample) as never);
    expect(decision.allowed).toBe(false);
  });
});
