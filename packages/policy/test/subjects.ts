import type { Actor, Resource } from "../src";
import {
  admin,
  backupJob,
  bookA2,
  childA,
  childB,
  coAuthorB,
  famANoConsent,
  parentA,
  parentAWithPin,
  parentC,
  printJob,
  aiJob,
  retarget,
  retentionJob,
  scope,
  siblingA,
  staffViewChildA,
  staffViewParentAWithPin,
  visitorA,
} from "./fixtures";

/**
 * Who is asking, and in what situation. Each subject is an actor plus an
 * optional change to the sample resource (a book under review, a family that
 * has revoked a consent, a book the co-author wasn't invited to). The
 * exhaustive matrix pins the decision for every action × subject.
 */
export interface Subject {
  readonly actor: Actor;
  readonly why: string;
  readonly resource?: <R extends Resource>(resource: R) => R;
}

export const subjects = {
  parent: { actor: parentA, why: "parent of the family, grown-up PIN not checked" },
  parentPin: { actor: parentAWithPin, why: "parent of the family with the grown-up PIN checked" },
  parentNoVpc: {
    actor: parentAWithPin,
    why: "parent with PIN, family has no consents yet",
    resource: (r) => retarget(r, { family: (f) => ({ ...famANoConsent, familyId: f.familyId }) }),
  },
  child: { actor: childA, why: "child of the family, contributor on the book" },
  sibling: { actor: siblingA, why: "child of the family, not a contributor" },
  childNoVpc: {
    actor: childA,
    why: "contributing child, family has no VPC on record",
    resource: (r) => retarget(r, { family: (f) => ({ ...famANoConsent, familyId: f.familyId }) }),
  },
  coAuthor: { actor: coAuthorB, why: "parent of another family invited to the book (PIN checked)" },
  coAuthorUninvited: {
    actor: coAuthorB,
    why: "the same co-author on a book they weren't invited to",
    resource: (r) => retarget(r, { book: (b) => ({ ...bookA2, family: b.family }) }),
  },
  coAuthorRevoked: {
    actor: coAuthorB,
    why: "invited co-author after the family revoked co_authors consent",
    resource: (r) => retarget(r, { family: (f) => scope(f.familyId, ["vpc", "share_links", "gallery", "narration"]) }),
  },
  otherParent: { actor: parentC, why: "parent of another family (PIN checked), not invited" },
  otherChild: { actor: childB, why: "child of another family" },
  staff: { actor: admin, why: "staff, book not under review" },
  staffReview: {
    actor: admin,
    why: "staff while the book is under review",
    resource: (r) => retarget(r, { book: (b) => ({ ...b, underStaffReview: true }) }),
  },
  staffView: {
    actor: staffViewParentAWithPin,
    why: "staff viewing the app as the family's parent (SS-190); the PIN flag never counts",
  },
  staffViewChild: { actor: staffViewChildA, why: "staff viewing the contributing child's kid screens (SS-190)" },
  system: { actor: backupJob, why: "the nightly backup job (SS-35), confined to database.backup" },
  retention: { actor: retentionJob, why: "the nightly retention job (SS-66), confined to its retention actions" },
  print: { actor: printJob, why: "the print renderer (SS-97), confined to printJob.render" },
  aiJob: { actor: aiJob, why: "the AI job runner (SS-83), confined to magicPolish.run" },
  visitor: { actor: visitorA, why: "someone holding book A's share link (SS-103), confined to book.viewShared" },
} satisfies Record<string, Subject>;

export type SubjectKey = keyof typeof subjects;

export const subjectKeys = Object.keys(subjects) as SubjectKey[];
