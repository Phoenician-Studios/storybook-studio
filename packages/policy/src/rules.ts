import type { Action, ResourceFor } from "./actions";
import type { Actor } from "./actors";
import { allow, deny, type Decision, type DenyReason } from "./decision";
import { isContributor, personOf, samePerson, type Relation } from "./relation";
import type { BookResource, BookRoomResource, ConsentPurpose, ContributorRole, FamilyScope, PageResource, PersonRef } from "./resources";

// The rules, one per action. Deny is the default everywhere: a rule allows
// only the relations it names. Checks every action gets before its rule
// (consent for children and co-authors) live in ./can.ts.

type Rule<A extends Action> = (actor: Actor, resource: ResourceFor<A>, relation: Relation) => Decision;

export type Rules = { readonly [A in Action]: Rule<A> };

const notAllowed: Record<Exclude<Relation, "familyParent">, DenyReason> = {
  familyChild: "child_not_allowed",
  coAuthor: "co_author_not_allowed",
  staff: "staff_not_allowed",
  system: "system_not_allowed",
  linkHolder: "visitor_not_allowed",
  outsider: "outside_family",
};

interface ParentOnlyOptions {
  /** Needs the grown-up PIN (the parent approval gate). */
  readonly pin?: boolean;
  /** Consents the resource's family must have granted. */
  readonly consents?: readonly ConsentPurpose[];
}

function missingConsent(family: FamilyScope, consents: readonly ConsentPurpose[] = []): boolean {
  return consents.some((purpose) => !family.consents.has(purpose));
}

/** Only a parent of the resource's own family. */
function parentOnly<R>(family: (resource: R) => FamilyScope, options: ParentOnlyOptions = {}) {
  return (actor: Actor, resource: R, relation: Relation): Decision => {
    if (relation !== "familyParent") return deny(notAllowed[relation]);
    if (missingConsent(family(resource), options.consents)) return deny("consent_required");
    if (options.pin && !(actor.kind === "parent" && actor.grownUpPinVerified)) {
      return deny("grown_up_pin_required");
    }
    return allow;
  };
}

/** The retention job acting on a family that has withdrawn VPC (SS-66). */
function withdrawnFamilyJob(actor: Actor, resource: { readonly family: FamilyScope }, relation: Relation): Decision {
  if (relation !== "system" || actor.kind !== "system" || actor.job !== "retention") return deny("system_only");
  return resource.family.consents.has("vpc") ? deny("consent_granted") : allow;
}

/** The retention job, on any family (SS-115): deleting and warning are never gated on consent. */
function retentionJobOnly(actor: Actor, _resource: unknown, relation: Relation): Decision {
  return relation === "system" && actor.kind === "system" && actor.job === "retention" ? allow : deny("system_only");
}

/**
 * Staff only (SS-167): legal holds. Every other person gets `staff_only`,
 * the family's own parents included, so a parent can neither set, clear nor
 * see a hold. Jobs are stopped earlier, in decide.
 */
function staffOnly(_actor: Actor, _resource: unknown, relation: Relation): Decision {
  return relation === "staff" ? allow : deny("staff_only");
}

const ownFamily = (resource: { readonly family: FamilyScope }) => resource.family;
const pageFamily = (resource: { readonly book: BookResource }) => resource.book.family;

/** Reading a book or anything in it. */
function readBook(book: BookResource, relation: Relation): Decision {
  switch (relation) {
    case "familyParent":
    case "familyChild": // the family bookshelf: children see their family's books
    case "coAuthor": // invited to this book
      return allow;
    case "staff":
      return book.underStaffReview ? allow : deny("staff_not_allowed");
    case "system":
      return deny("system_not_allowed");
    case "linkHolder":
      return deny("visitor_not_allowed");
    case "outsider":
      return deny("outside_family");
  }
}

/**
 * Leaving a suggestion (SS-90): grown-ups working on the book (its family's
 * parents, invited co-authors). Children don't leave suggestions.
 */
function suggest(actor: Actor, page: PageResource, relation: Relation): Decision {
  if (relation === "familyChild") return deny("child_not_allowed");
  return contributeToBook(actor, page.book, relation);
}

/**
 * Taking or dismissing a suggestion (SS-90): the child whose page it is (a
 * child credited on it), or the family's parent, who may also edit the page
 * directly (Clement, 2026-12-16). Co-authors only suggest.
 */
function decideSuggestion(actor: Actor, page: PageResource, relation: Relation): Decision {
  if (relation === "familyParent") return allow;
  if (relation !== "familyChild") return deny(notAllowed[relation]);
  const me = personOf(actor);
  const mine = me !== null && page.credits.some((c) => c.kind === "child" && me.kind === "child" && c.childProfileId === me.childProfileId);
  return mine ? allow : deny("not_your_page");
}

/** Staff, on a book while it is under staff review (SS-110). Everyone else is denied. */
function staffOnBookInReview(book: BookResource, relation: Relation): Decision {
  if (relation === "familyParent") return deny("staff_not_allowed");
  if (relation !== "staff") return deny(notAllowed[relation]);
  return book.underStaffReview ? allow : deny("staff_not_allowed");
}

/** Working on a book's content: parents of the family, contributing children, invited co-authors. */
function contributeToBook(actor: Actor, book: BookResource, relation: Relation): Decision {
  switch (relation) {
    case "familyParent":
    case "coAuthor":
      return allow;
    case "familyChild": {
      const me = personOf(actor);
      return me !== null && isContributor(book, me) ? allow : deny("not_a_contributor");
    }
    case "staff":
      return deny("staff_not_allowed");
    case "system":
      return deny("system_not_allowed");
    case "linkHolder":
      return deny("visitor_not_allowed");
    case "outsider":
      return deny("outside_family");
  }
}

/**
 * Changing a page. Adults other than the family's parents (co-authors) leave
 * suggestions on a child's page instead of overwriting it (product plan §4),
 * so a co-author can't change a page credited to a child.
 */
function changePage(actor: Actor, book: BookResource, credits: readonly PersonRef[], relation: Relation): Decision {
  const base = contributeToBook(actor, book, relation);
  if (!base.allowed) return base;
  if (relation === "coAuthor" && credits.some((c) => c.kind === "child")) {
    return deny("co_author_not_allowed");
  }
  return allow;
}

/**
 * Changing the words or the picture of a page (SS-87): as `changePage`, and a
 * child must hold one of the roles that covers that part on the book.
 * Grown-ups (the family's parents, invited co-authors) aren't limited by role.
 */
function changePagePart(
  actor: Actor,
  book: BookResource,
  credits: readonly PersonRef[],
  relation: Relation,
  allowedRoles: readonly ContributorRole[],
): Decision {
  const base = changePage(actor, book, credits, relation);
  if (!base.allowed || relation !== "familyChild") return base;
  const me = personOf(actor);
  if (me === null || me.kind !== "child") return deny("not_a_contributor");
  return book.childRoles.some((r) => r.childProfileId === me.childProfileId && allowedRoles.includes(r.role)) ? allow : deny("role_not_allowed");
}

/**
 * The live editing room (SS-121): `base` decides who, then the family's
 * legal hold closes it for everyone (SS-167), staff and jobs never join.
 */
function bookRoom(base: (actor: Actor, book: BookResource, relation: Relation) => Decision) {
  return (actor: Actor, room: BookRoomResource, relation: Relation): Decision => {
    if (relation === "staff") return deny("staff_not_allowed");
    const decision = base(actor, room.book, relation);
    if (!decision.allowed) return decision;
    return room.familyOnLegalHold ? deny("legal_hold") : allow;
  };
}

export const rules: Rules = {
  "family.read": parentOnly(ownFamily),
  // Who sees a child's book is the parent's to know (SS-105): no PIN or consent, like book.listShareLinks.
  "family.listShareLinks": parentOnly(ownFamily),
  "family.update": parentOnly(ownFamily),
  "family.delete": parentOnly(ownFamily, { pin: true }),
  "consent.read": parentOnly(ownFamily),
  // Changing consent (giving or withdrawing VPC, any toggle on or off) is
  // behind the grown-up PIN (SS-65), so a child on a signed-in device can't.
  // A forgotten PIN is replaced with the account password, so withdrawal is
  // never blocked for the parent.
  "consent.record": parentOnly(ownFamily, { pin: true }),
  // A separate consent can't stand without VPC, so it can only be turned on after it (SS-62).
  "consent.grantSeparate": parentOnly(ownFamily, { pin: true, consents: ["vpc"] }),
  "address.read": parentOnly(ownFamily),
  "address.manage": parentOnly(ownFamily),
  // The family's activity log (IDs only), for the family's parents and for staff support.
  // The parent's own grown-up PIN (SS-65). Setting it also needs the account
  // password and checking it is rate-limited; both in the data-access layer.
  "grownUpPin.set": parentOnly(ownFamily),
  "grownUpPin.unlock": parentOnly(ownFamily),
  // The privacy dashboard (SS-66): read-only, no PIN, open after a withdrawal.
  "childData.review": parentOnly(ownFamily),
  // A download of every child's data: behind the PIN, open after a withdrawal (SS-66).
  "childData.export": parentOnly(ownFamily, { pin: true }),
  // The withdrawal deletion (SS-66): the retention job, only while the family
  // still has no VPC. Giving consent again stops both at once.
  "childData.remindWithdrawn": withdrawnFamilyJob,
  "childData.purgeWithdrawn": withdrawnFamilyJob,
  "auditLog.read": (_actor, _resource, relation) => {
    if (relation === "familyParent" || relation === "staff") return allow;
    return deny(notAllowed[relation]);
  },

  "childProfile.list": parentOnly(ownFamily),
  // No child profile before verifiable parental consent (CLAUDE.md). Behind
  // the grown-up PIN too (SS-65): it sets the child's AI level, and the
  // check that a child PIN differs from the grown-up PIN must not become a
  // way to guess the grown-up PIN.
  "childProfile.create": parentOnly(ownFamily, { pin: true, consents: ["vpc"] }),
  "childProfile.read": (actor, resource, relation) => {
    if (relation === "familyParent") return allow;
    if (relation === "familyChild") {
      const me = personOf(actor);
      return me !== null && samePerson(me, { kind: "child", childProfileId: resource.childProfileId })
        ? allow
        : deny("child_not_allowed");
    }
    return deny(notAllowed[relation]);
  },
  "childProfile.update": parentOnly(ownFamily),
  // Deleting a child's profile, pages and drawings is behind the grown-up PIN
  // (SS-66), so a child on a signed-in device can't. It stays open without
  // VPC: a parent can always delete (COPPA §312.6).
  "childProfile.delete": parentOnly(ownFamily, { pin: true }),
  // A child signs in only under a parent session of their own family, and only after VPC (SS-64).
  "childProfile.signIn": parentOnly(ownFamily, { consents: ["vpc"] }),
  // The parent's AI setting, not data about the child, so it stays open after
  // a withdrawal (to turn AI off); AI calls themselves need VPC and ai_features.
  "childProfile.setAiLevel": parentOnly(ownFamily, { pin: true }),

  "book.list": (_actor, _resource, relation) =>
    relation === "familyParent" || relation === "familyChild" ? allow : deny(notAllowed[relation]),
  "book.create": (_actor, _resource, relation) =>
    relation === "familyParent" || relation === "familyChild" ? allow : deny(notAllowed[relation]),
  "book.read": (_actor, resource, relation) => readBook(resource, relation),
  "book.update": (actor, resource, relation) =>
    relation === "coAuthor" ? deny("co_author_not_allowed") : contributeToBook(actor, resource, relation),
  // Deleting a book is behind the grown-up PIN (SS-230), like a child's
  // profile. It stays open without VPC: a parent can always delete (COPPA §312.6).
  "book.delete": parentOnly(ownFamily, { pin: true }),
  "book.passTurn": (actor, resource, relation) => contributeToBook(actor, resource, relation),
  "book.submitForReview": (actor, resource, relation) =>
    relation === "coAuthor" ? deny("co_author_not_allowed") : contributeToBook(actor, resource, relation),
  // Publishing, sharing and printing need the parent approval gate (CLAUDE.md).
  "book.approve": parentOnly(ownFamily, { pin: true }),
  // The parent's PDF of an approved book (SS-104): behind the grown-up PIN,
  // like the other ways a book leaves the app. Never a child or a co-author.
  "book.downloadPdf": parentOnly(ownFamily, { pin: true, consents: ["vpc"] }),
  "book.createShareLink": parentOnly(ownFamily, { pin: true, consents: ["vpc", "share_links"] }),
  // Seeing and turning off a book's share links (SS-103) needs no PIN, VPC or
  // toggle: a parent can always stop a disclosure at once.
  "book.listShareLinks": parentOnly(ownFamily),
  "book.revokeShareLink": parentOnly(ownFamily),
  // The shared copy, read by whoever holds the link, while it works and the
  // family's VPC and share_links consents stand (SS-103).
  "book.viewShared": (_actor, link, relation) => {
    if (relation === "outsider") return deny("outside_family");
    if (relation !== "linkHolder") return deny("share_link_only");
    if (link.state === "revoked") return deny("share_link_revoked");
    if (link.state === "expired") return deny("share_link_expired");
    return missingConsent(link.family, ["vpc", "share_links"]) ? deny("consent_required") : allow;
  },
  "book.publishToGallery": parentOnly(ownFamily, { pin: true, consents: ["vpc", "gallery"] }),
  // Parent-only invites, with consent to disclose to that person (Legal Workplan §3).
  "book.inviteCoAuthor": parentOnly(ownFamily, { pin: true, consents: ["vpc", "co_authors"] }),
  "book.removeContributor": parentOnly(ownFamily),
  // Family members only (SS-87); people outside the family join by invitation (book.inviteCoAuthor).
  "book.addContributor": parentOnly(ownFamily, { consents: ["vpc"] }),
  "book.setMode": parentOnly(ownFamily),
  // Parent-mode templates (SS-69): the family's parent writing their own
  // book. Saving a plan is also a `book.update`, so VPC applies as there.
  "book.useParentPlanner": parentOnly(ownFamily, { consents: ["vpc"] }),
  // Parent-mode writing help (SS-80): the family's parent on their own
  // parent-mode book (the mode is checked in the data-access layer). Never a
  // child, never a co-author. VPC (childDataActions) and ai_features
  // (disclosures.ts) are checked in decide as well.
  "page.useParentWritingHelp": parentOnly(pageFamily, { consents: ["vpc", "ai_features"] }),

  "page.read": (_actor, resource, relation) => readBook(resource.book, relation),
  "page.create": (actor, resource, relation) => contributeToBook(actor, resource, relation),
  "page.update": (actor, resource, relation) => changePage(actor, resource.book, resource.credits, relation),
  "page.write": (actor, resource, relation) => changePagePart(actor, resource.book, resource.credits, relation, ["writer", "editor"]),
  "page.illustrate": (actor, resource, relation) => changePagePart(actor, resource.book, resource.credits, relation, ["illustrator", "editor"]),
  "page.delete": (actor, resource, relation) => changePage(actor, resource.book, resource.credits, relation),
  // Credits are generated from pages; to change one, a parent reassigns the page (CLAUDE.md).
  "page.reassignCredit": parentOnly(pageFamily),
  // Voice typing (SS-72): whoever may change the page's words. VPC
  // (childDataActions) and voice_input (disclosures.ts) are checked in decide.
  "page.dictate": (actor, resource, relation) => changePagePart(actor, resource.book, resource.credits, relation, ["writer", "editor"]),
  // Scribe mode (SS-72): the family's parent writes for a child on a
  // co-authored book (mode and child checked in packages/db).
  "page.scribe": parentOnly(pageFamily, { consents: ["vpc"] }),
  "suggestion.create": (actor, resource, relation) => suggest(actor, resource, relation),
  "suggestion.read": (_actor, resource, relation) => readBook(resource.book, relation),
  "suggestion.decide": (actor, resource, relation) => decideSuggestion(actor, resource, relation),
  // AI quota for a call on a page (SS-34): whoever may change the page. VPC
  // (childDataActions) and ai_features (disclosures.ts) are checked in decide.
  "aiQuota.consume": (actor, resource, relation) => changePage(actor, resource.book, resource.credits, relation),
  // The AI level for a call on a page (SS-36): the same people as the quota.
  // VPC (childDataActions) and ai_features (disclosures.ts) are checked in decide.
  "aiAccess.read": (actor, resource, relation) => changePage(actor, resource.book, resource.credits, relation),
  // The AI-use log row for a call on a page (SS-82): the same people as the
  // AI level read. VPC (childDataActions) and ai_features (disclosures.ts) too.
  "aiUse.record": (actor, resource, relation) => changePage(actor, resource.book, resource.credits, relation),
  "aiModeration.flag": (actor, resource, relation) => changePage(actor, resource.book, resource.credits, relation),
  // A flag on the book's own story text (SS-106): whoever works on the book's
  // content, as page.create. Co-authors included, since their own page text
  // and suggestions are scanned too. VPC (childDataActions) is checked in decide.
  "storyText.flag": (actor, resource, relation) => contributeToBook(actor, resource, relation),
  "storyText.keepForPrivatePrint": parentOnly(ownFamily, { pin: true }),
  // AI versions of the page's picture (SS-86): saving, choosing and undoing
  // change the page; VPC (childDataActions) applies to all three, and
  // ai_features (disclosures.ts) to saving and choosing, never to undo.
  "aiVersion.save": (actor, resource, relation) => changePagePart(actor, resource.book, resource.credits, relation, ["illustrator", "editor"]),
  "aiVersion.choose": (actor, resource, relation) => changePagePart(actor, resource.book, resource.credits, relation, ["illustrator", "editor"]),
  "aiVersion.keepOriginal": (actor, resource, relation) => changePagePart(actor, resource.book, resource.credits, relation, ["illustrator", "editor"]),
  "aiVersion.read": (_actor, resource, relation) => readBook(resource.book, relation),
  // SS-83: asking for Magic Polish stores its result as AI versions, so the same people as aiVersion.save.
  "magicPolish.request": (actor, resource, relation) => changePagePart(actor, resource.book, resource.credits, relation, ["illustrator", "editor"]),
  "magicPolish.run": (actor, _resource, relation) =>
    relation === "system" && actor.kind === "system" && actor.job === "ai" ? allow : deny("system_only"),
  "magicPolish.cancel": (actor, _resource, relation) =>
    relation === "system" && actor.kind === "system" && actor.job === "ai" ? allow : deny("system_only"),

  "asset.read": (actor, resource, relation) => {
    if (resource.book !== null) return readBook(resource.book, relation);
    // A family-level asset (not in a book): the family's parents, or the child who made it.
    if (relation === "familyParent") return allow;
    if (relation === "familyChild") {
      const me = personOf(actor);
      return me !== null && resource.createdBy !== null && samePerson(me, resource.createdBy)
        ? allow
        : deny("child_not_allowed");
    }
    return deny(notAllowed[relation]);
  },
  // No upload before verifiable parental consent (CLAUDE.md).
  "asset.upload": (actor, resource, relation) => {
    if (!resource.family.consents.has("vpc")) return deny("consent_required");
    return contributeToBook(actor, resource, relation);
  },
  "asset.delete": (actor, resource, relation) => {
    if (relation === "familyParent") return allow;
    if (relation === "familyChild" || relation === "coAuthor") {
      const me = personOf(actor);
      return me !== null && resource.createdBy !== null && samePerson(me, resource.createdBy)
        ? allow
        : deny(notAllowed[relation]);
    }
    return deny(notAllowed[relation]);
  },

  // Image moderation (SS-107) runs on the server right after an image is
  // stored, for the person who stored it (or the family's parent). The
  // vendor is a `safety_moderation` service provider (disclosures.ts):
  // integral, so no separate toggle, but VPC like any child data.
  "asset.moderate": (actor, resource, relation) => {
    if (relation === "familyParent") return allow;
    if (relation === "familyChild" || relation === "coAuthor") {
      const me = personOf(actor);
      return me !== null && resource.createdBy !== null && samePerson(me, resource.createdBy)
        ? allow
        : deny(notAllowed[relation]);
    }
    return deny(notAllowed[relation]);
  },

  // The character library (SS-75) belongs to the family: its parents and
  // children share it. Invited co-authors and staff never see it.
  "character.list": (_actor, _resource, relation) =>
    relation === "familyParent" || relation === "familyChild" ? allow : deny(notAllowed[relation]),
  "character.create": (_actor, _resource, relation) =>
    relation === "familyParent" || relation === "familyChild" ? allow : deny(notAllowed[relation]),

  "order.list": parentOnly(ownFamily),
  // Only the parent is ever charged; printing goes through the approval gate.
  "order.create": parentOnly(ownFamily, { pin: true }),
  "order.read": parentOnly(ownFamily),

  // No messaging feature exists yet. Children message no one (CLAUDE.md), and
  // no one messages a child. Parents may reach other parents of their own family.
  "message.send": (_actor, resource, relation) => {
    if (relation === "familyChild") return deny("child_not_allowed");
    if (relation !== "familyParent") return deny("messaging_not_allowed");
    const { recipient } = resource;
    return recipient.kind === "parent" && recipient.familyId === resource.family.familyId
      ? allow
      : deny("messaging_not_allowed");
  },

  "staffQueue.review": (_actor, _resource, relation) =>
    relation === "staff" ? allow : deny("staff_not_allowed"),
  // The review queue's context and decisions (SS-110): staff only, and only
  // on a book that is in the queue (an open flag, a review hold or an active
  // print job). Not a child-data action: a review never changes the child's
  // work, and it must stay possible after a family withdraws consent.
  "staffReview.viewContext": (_actor, resource, relation) => staffOnBookInReview(resource, relation),
  "staffReview.decide": (_actor, resource, relation) => staffOnBookInReview(resource, relation),
  // The staff admin surface (SS-171): a verified staff session only. Parents,
  // children and jobs never reach it.
  "staffArea.enter": staffOnly,
  // The god view (SS-190): only a verified staff member starts one. What the
  // view may then do is decided in decide (staffViewActions), as the viewed
  // parent or child, view-only.
  "staffView.start": staffOnly,

  // Print rendering (SS-97), and the parent's screen PDF (SS-104): only the print job, on a book of any family.
  // VPC is checked in decide (childDataActions); the approval, flags and
  // holds are re-checked in SQL by the data-access layer when the job runs.
  "printJob.render": (actor, _resource, relation) =>
    relation === "system" && actor.kind === "system" && actor.job === "print" ? allow : deny("system_only"),

  // The nightly backup (SS-35): the whole database, exported to a private
  // bucket with a retention limit. Only the backup job; no person, staff
  // included, exports the database through the app.
  "database.backup": (actor, _resource, relation) =>
    relation === "system" && actor.kind === "system" && actor.job === "backup" ? allow : deny("system_only"),

  // Deleting R2 objects whose rows are already gone (SS-66). Only the nightly
  // retention job; a parent's own deletion queues the objects and purges them
  // in the same request through the data-access layer.
  "media.purge": (actor, _resource, relation) =>
    relation === "system" && actor.kind === "system" && actor.job === "retention" ? allow : deny("system_only"),

  // Expired AI rate-limit windows (SS-34). Only the nightly retention job.
  "aiQuota.purgeExpired": (actor, _resource, relation) =>
    relation === "system" && actor.kind === "system" && actor.job === "retention" ? allow : deny("system_only"),

  // The retention schedule (SS-115): only the nightly retention job deletes
  // or warns, on any family, whatever its consents.
  "retention.purgeFamilyData": retentionJobOnly,
  "retention.warnFamily": retentionJobOnly,
  "retention.purgeSessions": retentionJobOnly,
  // Narration goes within 7 days of the toggle going off; never while it's on.
  "retention.purgeNarration": (actor, resource, relation) => {
    const decision = retentionJobOnly(actor, resource, relation);
    if (!decision.allowed) return decision;
    return resource.family.consents.has("narration") ? deny("consent_granted") : allow;
  },
  // The dashboard notice of a coming retention deletion: the family's parents, no PIN.
  "retentionNotice.read": parentOnly(ownFamily),
  // Staff sign-in records (SS-171): only the nightly retention job.
  "retention.purgeStaffAuth": retentionJobOnly,
  // A parent's whole-account deletion (SS-165): the parent asks with
  // family.delete (grown-up PIN and account password); the retention job
  // finishes a request a legal hold or a failure left pending, and later
  // deletes what the closed account kept once its periods run out.
  "retention.deleteAccount": retentionJobOnly,
  "retention.purgeClosedAccount": retentionJobOnly,

  // Legal holds (SS-167): staff set, clear and see them; the retention job
  // ends expired ones and deletes old records. Never gated on consent: a
  // hold must work for a family that withdrew consent too.
  "legalHold.read": staffOnly,
  "legalHold.list": staffOnly,
  "legalHold.set": staffOnly,
  "legalHold.clear": staffOnly,
  "legalHold.expire": retentionJobOnly,
  "legalHold.purgeRecords": retentionJobOnly,
  // The parents' download ZIPs (SS-166): only the nightly retention job deletes leftovers.
  "retention.purgeDataExports": retentionJobOnly,
  // The parents' screen PDFs of books (SS-104): only the retention job deletes leftovers.
  "retention.purgeBookPdfs": retentionJobOnly,
  "retention.purgeShareLinks": retentionJobOnly,
  // Parents' contacts at the email provider (SS-180): only the nightly retention job deletes them.
  "retention.deleteEmailContacts": retentionJobOnly,
  // The waitlist (SS-45): only the nightly retention job deletes addresses past their period.
  "retention.purgeWaitlist": retentionJobOnly,

  // The live editing room (SS-121). Joining follows reading the book (the
  // family bookshelf, invited co-authors), editing follows working on it.
  // The VPC gate (childDataActions) and the co-author consent apply in decide.
  "bookRoom.join": bookRoom((_actor, book, relation) => readBook(book, relation)),
  "bookRoom.edit": bookRoom((actor, book, relation) => contributeToBook(actor, book, relation)),
  // Wiping deleted books' rooms: only the nightly retention job.
  "bookRoom.purge": retentionJobOnly,
};
