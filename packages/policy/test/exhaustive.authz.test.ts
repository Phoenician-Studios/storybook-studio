import { describe, expect, it } from "vitest";
import { actions, decide, familyOf, type Action, type DenyReason, type Resource } from "../src";
import { samples } from "./fixtures";
import { subjectKeys, subjects, type SubjectKey } from "./subjects";

// The exhaustive authorization matrix (SS-28): the decision for every action
// against every subject (actor × situation), on a sample resource of the
// action's resource type. Every cell is written out, so any change to a rule
// shows up here as a failing cell and has to be made on purpose, in review.
//
// Adding an action without a row, or a subject without a column, is a type
// error. When a rule changes on purpose, update the cells it changes and say
// why in the PR.

/** Allowed. Anything else is the expected deny reason. */
const Y = true;
type Expected = true | DenyReason;
type Row = { readonly [S in SubjectKey]: Expected };

const expected: { readonly [A in Action]: Row } = {
  "family.read": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: "child_not_allowed",
  },
  "family.update": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "family.delete": {
    parent: "grown_up_pin_required", parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "consent.read": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: "child_not_allowed",
  },
  "consent.record": {
    parent: "grown_up_pin_required", parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "consent.grantSeparate": {
    parent: "grown_up_pin_required", parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "address.read": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: "child_not_allowed",
  },
  "address.manage": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "grownUpPin.set": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "grownUpPin.unlock": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "auditLog.read": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: Y, staffReview: Y, system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: "child_not_allowed",
  },
  // The privacy dashboard (SS-66): the family's parents, PIN or not, VPC or not.
  "childData.review": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: "child_not_allowed",
  },
  // Downloading every child's data (SS-66): the parent with the PIN, also without VPC.
  "childData.export": {
    parent: "grown_up_pin_required", parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // The withdrawal deletion (SS-66): the retention job, only once the family has no VPC (family A has it).
  "childData.remindWithdrawn": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "consent_required",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: "consent_granted", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // The withdrawal deletion (SS-66): the retention job, only once the family has no VPC (family A has it).
  "childData.purgeWithdrawn": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "consent_required",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: "consent_granted", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "childProfile.list": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: "child_not_allowed",
  },
  "childProfile.create": {
    parent: "grown_up_pin_required", parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "childProfile.read": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: Y, sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: Y,
  },
  "childProfile.update": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "childProfile.delete": {
    parent: "grown_up_pin_required", parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "childProfile.signIn": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "childProfile.setAiLevel": {
    parent: "grown_up_pin_required", parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "book.list": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: Y, sibling: Y, childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: Y,
  },
  "book.create": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: Y, childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "book.read": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: Y, sibling: Y, childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: Y, system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: Y,
  },
  "book.update": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "book.delete": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "book.submitForReview": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "book.passTurn": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "book.approve": {
    parent: "grown_up_pin_required", parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // SS-104: the parent's PDF of an approved book, as book.approve: the family's parent with the grown-up PIN and VPC.
  "book.downloadPdf": {
    parent: "grown_up_pin_required", parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "book.createShareLink": {
    parent: "grown_up_pin_required", parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "book.publishToGallery": {
    parent: "grown_up_pin_required", parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "book.inviteCoAuthor": {
    parent: "grown_up_pin_required", parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "book.removeContributor": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "book.addContributor": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "book.setMode": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "book.useParentPlanner": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // SS-80: the family's parent only (parent mode is checked in packages/db), with VPC and ai_features.
  "page.useParentWritingHelp": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "page.read": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: Y, sibling: Y, childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: Y, system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: Y,
  },
  "page.create": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "page.update": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // SS-87: as page.update, and a child needs a role covering words or pictures (child-a writes and draws).
  "page.write": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // SS-72: voice typing, the same people as page.write, with VPC and voice_input.
  "page.dictate": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // SS-72: scribe mode, the family's parent only (co-authored book and the child checked in packages/db).
  "page.scribe": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "page.illustrate": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // AI quota (SS-34): as page.update; VPC and ai_features are checked too.
  "aiQuota.consume": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "aiAccess.read": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // The AI-use log row (SS-82): as aiAccess.read.
  "aiUse.record": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // The moderation flag on AI output (SS-159): as aiUse.record, written in the same AI call.
  "aiModeration.flag": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // A flag on the book's own story text (SS-106): as page.create, whoever works on the book's content.
  "storyText.flag": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // Keeping a personal-info flag for a private print (SS-173): as book.approve,
  // the family's parent behind the grown-up PIN, never a child or staff.
  "storyText.keepForPrivatePrint": {
    parent: "grown_up_pin_required", parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // AI versions of the page's picture (SS-86). Saving and choosing: as
  // aiUse.record (VPC and ai_features). Undo: as page.update (VPC only, never
  // ai_features). Reading: as page.read.
  "aiVersion.save": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "aiVersion.choose": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "aiVersion.keepOriginal": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "aiVersion.read": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: Y, sibling: Y, childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: Y, system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: Y,
  },
  // SS-83: asking for Magic Polish, as aiVersion.save (VPC and ai_features).
  "magicPolish.request": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // SS-83: only the AI job closes a request it may not run; no consent needed (it processes no child data).
  "magicPolish.cancel": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "consent_required",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "consent_required",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: Y,
    staffView: "view_only", staffViewChild: "view_only",
  },
  // SS-83: only the AI job runs a queued request, with VPC and ai_features.
  "magicPolish.run": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "consent_required",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "consent_required",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: Y,
    staffView: "view_only", staffViewChild: "view_only",
  },
  "page.delete": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "page.reassignCredit": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "suggestion.create": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "suggestion.read": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: Y, sibling: Y, childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: Y, system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: Y,
  },
  "suggestion.decide": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_your_page", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "asset.read": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: Y, sibling: Y, childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: Y, system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: Y,
  },
  "asset.upload": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "asset.delete": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: Y, sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "asset.moderate": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "character.list": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: Y, childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: Y,
  },
  "character.create": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: Y, childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "order.list": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: "child_not_allowed",
  },
  "order.create": {
    parent: "grown_up_pin_required", parentPin: Y, parentNoVpc: "consent_required",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "order.read": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: "child_not_allowed",
  },
  "message.send": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "messaging_not_allowed", coAuthorUninvited: "messaging_not_allowed", coAuthorRevoked: "messaging_not_allowed",
    otherParent: "messaging_not_allowed", otherChild: "messaging_not_allowed",
    staff: "messaging_not_allowed", staffReview: "messaging_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "staffQueue.review": {
    parent: "staff_not_allowed", parentPin: "staff_not_allowed", parentNoVpc: "staff_not_allowed",
    child: "staff_not_allowed", sibling: "staff_not_allowed", childNoVpc: "staff_not_allowed",
    coAuthor: "staff_not_allowed", coAuthorUninvited: "staff_not_allowed", coAuthorRevoked: "staff_not_allowed",
    otherParent: "staff_not_allowed", otherChild: "staff_not_allowed",
    staff: Y, staffReview: Y, system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // SS-110: the review queue's context and decisions, staff only and only
  // while the book is in the queue. Children and co-authors are stopped by
  // the consent checks first when the family has none.
  "staffReview.viewContext": {
    parent: "staff_not_allowed", parentPin: "staff_not_allowed", parentNoVpc: "staff_not_allowed",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: Y, system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "staffReview.decide": {
    parent: "staff_not_allowed", parentPin: "staff_not_allowed", parentNoVpc: "staff_not_allowed",
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "co_author_not_allowed", coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: Y, system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // SS-171: the staff admin surface. Staff only; every parent, child and job is denied.
  "staffArea.enter": {
    parent: "staff_only", parentPin: "staff_only", parentNoVpc: "staff_only",
    child: "staff_only", sibling: "staff_only", childNoVpc: "staff_only",
    coAuthor: "staff_only", coAuthorUninvited: "staff_only", coAuthorRevoked: "staff_only",
    otherParent: "staff_only", otherChild: "staff_only",
    staff: Y, staffReview: Y, system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // SS-190: only staff start the god view; a view can't start another.
  "staffView.start": {
    parent: "staff_only", parentPin: "staff_only", parentNoVpc: "staff_only",
    child: "staff_only", sibling: "staff_only", childNoVpc: "consent_required",
    coAuthor: "staff_only", coAuthorUninvited: "staff_only", coAuthorRevoked: "staff_only",
    otherParent: "staff_only", otherChild: "staff_only",
    staff: Y, staffReview: Y, system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // SS-97: only the print job renders print files, and only with VPC (childDataActions).
  "printJob.render": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "consent_required",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "consent_required",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: "system_not_allowed", print: Y, aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // SS-35: only the backup job may export the database. No person, staff included.
  "database.backup": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "system_only",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: Y, retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // The media deletion queue (SS-66): the retention job only.
  "media.purge": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "system_only",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: Y, print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // Expired AI rate-limit windows (SS-34): the retention job only.
  "aiQuota.purgeExpired": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "system_only",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: Y, print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // The retention schedule (SS-115): the retention job only, on any family, whatever its consents.
  "retention.purgeFamilyData": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "consent_required",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: Y, print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "retention.warnFamily": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "consent_required",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: Y, print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // Narration recordings once narration is off: family A still has narration on.
  "retention.purgeNarration": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "consent_required",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: "consent_granted", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // Expired sign-in records: IDs and times only, not family-scoped.
  "retention.purgeSessions": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "system_only",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: Y, print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // SS-171: expired staff sign-in records. No family data; the retention job only.
  // SS-165: finishing a held or failed account deletion, and deleting what a closed account kept. The retention job only.
  "retention.deleteAccount": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "consent_required",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: Y, print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "retention.purgeClosedAccount": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "consent_required",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: Y, print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "retention.purgeStaffAuth": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "system_only",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: Y, print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // The dashboard notice of a coming retention deletion: like family.read.
  "retentionNotice.read": {
    parent: Y, parentPin: Y, parentNoVpc: Y,
    child: "child_not_allowed", sibling: "child_not_allowed", childNoVpc: "consent_required",
    coAuthor: "outside_family", coAuthorUninvited: "outside_family", coAuthorRevoked: "outside_family",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: Y, staffViewChild: "child_not_allowed",
  },
  // Legal holds (SS-167): staff only. The family's own parents get staff_only
  // too, so no one in the family can set, clear or see a hold. (A child with
  // no VPC is stopped earlier by the consent check every action gets.)
  "legalHold.read": {
    parent: "staff_only", parentPin: "staff_only", parentNoVpc: "staff_only",
    child: "staff_only", sibling: "staff_only", childNoVpc: "consent_required",
    coAuthor: "staff_only", coAuthorUninvited: "staff_only", coAuthorRevoked: "staff_only",
    otherParent: "staff_only", otherChild: "staff_only",
    staff: Y, staffReview: Y, system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "legalHold.list": {
    parent: "staff_only", parentPin: "staff_only", parentNoVpc: "staff_only",
    child: "staff_only", sibling: "staff_only", childNoVpc: "staff_only",
    coAuthor: "staff_only", coAuthorUninvited: "staff_only", coAuthorRevoked: "staff_only",
    otherParent: "staff_only", otherChild: "staff_only",
    staff: Y, staffReview: Y, system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "legalHold.set": {
    parent: "staff_only", parentPin: "staff_only", parentNoVpc: "staff_only",
    child: "staff_only", sibling: "staff_only", childNoVpc: "consent_required",
    coAuthor: "staff_only", coAuthorUninvited: "staff_only", coAuthorRevoked: "staff_only",
    otherParent: "staff_only", otherChild: "staff_only",
    staff: Y, staffReview: Y, system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "legalHold.clear": {
    parent: "staff_only", parentPin: "staff_only", parentNoVpc: "staff_only",
    child: "staff_only", sibling: "staff_only", childNoVpc: "consent_required",
    coAuthor: "staff_only", coAuthorUninvited: "staff_only", coAuthorRevoked: "staff_only",
    otherParent: "staff_only", otherChild: "staff_only",
    staff: Y, staffReview: Y, system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // Expired holds and old hold records: the retention job only.
  "legalHold.expire": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "consent_required",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: Y, print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "legalHold.purgeRecords": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "system_only",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: Y, print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // SS-166: new row. Only the retention job deletes leftover download ZIPs.
  // SS-121: the live editing room. Joining follows book.read, without staff
  // (they review through staffReview.viewContext) and with VPC for everyone
  // (childDataActions); editing follows page.create.
  "bookRoom.join": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: Y, childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "bookRoom.edit": {
    parent: Y, parentPin: Y, parentNoVpc: "consent_required",
    child: Y, sibling: "not_a_contributor", childNoVpc: "consent_required",
    coAuthor: Y, coAuthorUninvited: "outside_family", coAuthorRevoked: "consent_required",
    otherParent: "outside_family", otherChild: "outside_family",
    staff: "staff_not_allowed", staffReview: "staff_not_allowed", system: "system_not_allowed", retention: "system_not_allowed", print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "bookRoom.purge": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "system_only",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: Y, print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "retention.purgeDataExports": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "system_only",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: Y, print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "retention.purgeBookPdfs": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "system_only",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: Y, print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  "retention.deleteEmailContacts": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "system_only",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: Y, print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
  // The waitlist (SS-45): the retention job only. No action reads the list.
  "retention.purgeWaitlist": {
    parent: "system_only", parentPin: "system_only", parentNoVpc: "system_only",
    child: "system_only", sibling: "system_only", childNoVpc: "system_only",
    coAuthor: "system_only", coAuthorUninvited: "system_only", coAuthorRevoked: "system_only",
    otherParent: "system_only", otherChild: "system_only",
    staff: "system_only", staffReview: "system_only", system: "system_not_allowed", retention: Y, print: "system_not_allowed", aiJob: "system_not_allowed",
    staffView: "view_only", staffViewChild: "view_only",
  },
};

describe("exhaustive authorization matrix: every action × subject", () => {
  const cells = actions.flatMap((action) => subjectKeys.map((key) => [action, key] as const));

  it.each(cells)("%s as %s", (action, key) => {
    const subject: { readonly actor: (typeof subjects)[SubjectKey]["actor"]; readonly resource?: <R extends Resource>(r: R) => R } =
      subjects[key];
    const resource = subject.resource ? subject.resource(samples[action] as Resource) : samples[action];
    const want = expected[action][key];
    const decision = decide(subject.actor, action, resource as never);
    expect(decision).toEqual(want === true ? { allowed: true } : { allowed: false, reason: want });
  });

  it("has a row for every action and a cell for every subject", () => {
    expect(Object.keys(expected).sort()).toEqual([...actions].sort());
    for (const action of actions) {
      expect(Object.keys(expected[action]).sort()).toEqual([...subjectKeys].sort());
    }
  });

  it("covers every resource type", () => {
    const covered = new Set(actions.map((a) => (samples[a] as Resource).type));
    const all = {
      family: true,
      childProfile: true,
      book: true,
      bookRoom: true,
      page: true,
      asset: true,
      order: true,
      message: true,
      staffQueue: true,
      database: true,
    } satisfies Record<Resource["type"], true>;
    expect([...covered].sort()).toEqual(Object.keys(all).sort());
  });

  it("uses family A resources, so the other-family subjects are real cross-family attempts", () => {
    for (const action of actions) {
      const family = familyOf(samples[action] as Resource);
      if (family !== null) expect(family.familyId).toBe("fam-a");
    }
  });

  it("never lets another family's parent or child do anything", () => {
    for (const action of actions) {
      expect(expected[action].otherParent).not.toBe(true);
      expect(expected[action].otherChild).not.toBe(true);
      expect(expected[action].coAuthorUninvited).not.toBe(true);
    }
  });

  it("never lets a child act without VPC", () => {
    for (const action of actions) expect(expected[action].childNoVpc).not.toBe(true);
  });

  it("never lets a child buy, share, publish, invite, message or approve", () => {
    const parentOnly: Action[] = [
      "order.create",
      "book.createShareLink",
      "book.publishToGallery",
      "book.inviteCoAuthor",
      "message.send",
      "book.approve",
      "book.downloadPdf",
      "storyText.keepForPrivatePrint",
      "family.delete",
    ];
    for (const action of parentOnly) {
      expect(expected[action].child).not.toBe(true);
      expect(expected[action].sibling).not.toBe(true);
    }
  });

  it("puts approving, sharing, publishing, inviting, printing, deleting the family, changing consent and changing AI levels behind the grown-up PIN", () => {
    const gated: Action[] = [
      "consent.record",
      "consent.grantSeparate",
      "childProfile.create",
      "childProfile.setAiLevel",
      "book.approve",
      "storyText.keepForPrivatePrint",
      "book.createShareLink",
      "book.publishToGallery",
      "book.inviteCoAuthor",
      "order.create",
      "family.delete",
      "childProfile.delete",
      "childData.export",
      "book.downloadPdf",
    ];
    for (const action of gated) {
      expect(expected[action].parent).toBe("grown_up_pin_required");
      expect(expected[action].parentPin).toBe(true);
    }
  });
});
