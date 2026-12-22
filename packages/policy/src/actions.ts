import type {
  AssetResource,
  BookResource,
  BookRoomResource,
  ChildProfileResource,
  DatabaseResource,
  FamilyResource,
  MessageResource,
  OrderResource,
  PageResource,
  SharedBookResource,
  StaffQueueResource,
} from "./resources";

/**
 * Every action the policy knows, and the resource type it applies to.
 * Adding an action here without a rule in ./rules.ts is a type error, and
 * without allowed and denied test cases it is a test failure.
 */
export interface ActionResourceMap {
  "family.read": FamilyResource;
  /** See the family's working share links and when each was opened (SS-105). Parent-only, and not in a staff view. */
  "family.listShareLinks": FamilyResource;
  "family.update": FamilyResource;
  "family.delete": FamilyResource;
  "consent.read": FamilyResource;
  "consent.record": FamilyResource;
  /** Turn a separate-consent toggle on (SS-62). Turning one off is `consent.record`, always open to the parent. */
  "consent.grantSeparate": FamilyResource;
  "address.read": FamilyResource;
  "address.manage": FamilyResource;
  "auditLog.read": FamilyResource;
  /**
   * Review everything the service holds about the family's children, child by
   * child, on the privacy dashboard (SS-66). Read-only; open to the family's
   * parents at any time, also after consent is withdrawn (COPPA §312.6).
   */
  "childData.review": FamilyResource;
  /**
   * Download everything held about the family's children (SS-66). Behind the
   * grown-up PIN; open without VPC, so it works during the 30 days after a
   * withdrawal.
   */
  "childData.export": FamilyResource;
  /**
   * Email the parents of a family that withdrew consent about the coming
   * deletion (day 1 and day 23) and when it is done (SS-66). The retention
   * job only, and only while the family has no VPC.
   */
  "childData.remindWithdrawn": FamilyResource;
  /**
   * Delete all of a family's child data 30 days after consent was withdrawn
   * (SS-66). The retention job only, and only while the family has no VPC.
   */
  "childData.purgeWithdrawn": FamilyResource;
  /**
   * Set or change the parent's own grown-up PIN (SS-65). The data-access
   * layer also checks the account password; the PIN itself isn't needed, so
   * a forgotten PIN can always be replaced.
   */
  "grownUpPin.set": FamilyResource;
  /**
   * Check the grown-up PIN to open the parent approval gate on this session,
   * or to leave kid mode (SS-65). Acted by the parent session the device
   * holds, also while it is in kid mode, never by a child.
   */
  "grownUpPin.unlock": FamilyResource;

  "childProfile.list": FamilyResource;
  "childProfile.create": FamilyResource;
  "childProfile.read": ChildProfileResource;
  "childProfile.update": ChildProfileResource;
  "childProfile.delete": ChildProfileResource;
  /**
   * Sign a child in under this parent's session, with the child's PIN or
   * picture password (SS-64). Acted by the parent session the device holds,
   * never by a child: a signed-in child can't switch to a sibling.
   */
  "childProfile.signIn": ChildProfileResource;
  /** Change a child's AI level (Off / Light / Full) after creation (SS-65). Behind the grown-up PIN. */
  "childProfile.setAiLevel": ChildProfileResource;

  "book.list": FamilyResource;
  "book.create": FamilyResource;
  "book.read": BookResource;
  "book.update": BookResource;
  "book.delete": BookResource;
  "book.submitForReview": BookResource;
  /**
   * Pass the turn on a book to the next person (SS-89): anyone working on it
   * (the family's parents, a contributing child, an invited co-author). Who
   * may be next is checked in the data layer: people on the book.
   */
  "book.passTurn": BookResource;
  "book.approve": BookResource;
  /**
   * Download the screen PDF of an approved book (SS-104): ask for it to be
   * made, see whether it is ready, and fetch it through its short-lived
   * signed URL. The family's parent with the grown-up PIN only, never a
   * child or an invited co-author. The data-access layer also requires an
   * approved (or printed) book with no open flag or review hold.
   */
  "book.downloadPdf": BookResource;
  "book.createShareLink": BookResource;
  /** See a book's share links: when each was made, runs out and was opened (SS-105), never the link itself (SS-103). Parent-only. */
  "book.listShareLinks": BookResource;
  /** Turn a share link off (SS-103). Parent-only, always open: no PIN and no consent needed to stop sharing. */
  "book.revokeShareLink": BookResource;
  /** Read the shared copy of a book through its share link (SS-103). Only the link's holder, only while it works. */
  "book.viewShared": SharedBookResource;
  "book.publishToGallery": BookResource;
  "book.inviteCoAuthor": BookResource;
  "book.removeContributor": BookResource;
  /**
   * Add a family member (the parent, or one of the family's children) to a
   * book with roles, or change their roles (SS-87). Parent-only; a child on
   * a book is the child's data, so VPC first.
   */
  "book.addContributor": BookResource;
  /** Set the book's mode: kid, parent or co-authored (SS-87). Parent-only. */
  "book.setMode": BookResource;
  /**
   * Plan a parent-authored book with the parent planner and its templates
   * (SS-69: bedtime story, first day of school, new sibling, family history,
   * memory book). The family's parent only, never a child or a co-author.
   * The data-access layer also requires a book in parent mode.
   */
  "book.useParentPlanner": BookResource;
  /**
   * Ask the parent-mode writing help about a page's words (SS-80: structure,
   * rhyme, editing, for one page or a passage of it). The family's parent
   * only, never a child or a co-author, with VPC and the family's
   * ai_features consent. The data-access layer also requires a book in
   * parent mode; the AI client then checks the AI level, flags and quota.
   */
  "page.useParentWritingHelp": PageResource;

  "page.read": PageResource;
  "page.create": BookResource;
  /** Change a page's layout and other non-content settings: whoever may change the page. */
  "page.update": PageResource;
  /** Change a page's words (SS-87): as page.update, and a child needs the writer or editor role. */
  "page.write": PageResource;
  /** Change a page's picture (SS-87): as page.update, and a child needs the illustrator or editor role. */
  "page.illustrate": PageResource;
  "page.delete": PageResource;
  "page.reassignCredit": PageResource;
  /**
   * Turn speech into words for a page (SS-72, voice typing): the same people
   * as `page.write`, with VPC and the family's `voice_input` consent. The
   * audio goes to the speech vendor in real time and is never stored; the
   * words come back to the editor, which saves them as a `page.write`.
   */
  "page.dictate": PageResource;
  /**
   * Write a page's words for a child in scribe mode (SS-72): the family's
   * parent only, with VPC. The data-access layer also requires a co-authored
   * book and a child on it in a role that covers the words; the first words
   * then credit that child, never the parent.
   */
  "page.scribe": PageResource;
  /** Leave a suggestion on a page (SS-90): the family's parents and invited co-authors; never children. */
  "suggestion.create": PageResource;
  /** Read a page's open suggestions (SS-90): whoever may read the book. */
  "suggestion.read": PageResource;
  /**
   * Take or dismiss a suggestion on a page (SS-90): a child credited on the
   * page, or the family's parent. Taking new words is also a `page.write`.
   */
  "suggestion.decide": PageResource;
  /**
   * Use AI rate-limit quota for one AI helper call on this page (SS-34): the
   * page's family's window and, for a child, the child's own. Whoever may
   * change the page, with VPC and the family's ai_features consent.
   */
  "aiQuota.consume": PageResource;
  /**
   * Read the AI level that applies to an AI helper call on this page (SS-36):
   * the acting child's level and the levels of the children credited on the
   * page. Whoever may change the page, with VPC and the family's ai_features
   * consent. The AI client's access check calls it before every AI call.
   */
  "aiAccess.read": PageResource;
  /**
   * Write one row of the book's AI-use log for an AI helper call on this page
   * (SS-82): feature, page, model and time, never content. The same people as
   * `aiAccess.read`, with VPC and the family's ai_features consent. The AI
   * client writes it after moderation, before it releases the output.
   */
  "aiUse.record": PageResource;
  /**
   * Record a moderation flag on AI output for this page (SS-159): the
   * category, the AI feature, the page and the time, never content. Written
   * by the AI client when moderation drops an output; the admin review queue
   * (SS-110) reads it. The same people as `aiUse.record`.
   */
  "aiModeration.flag": PageResource;
  /**
   * Record a moderation flag on the book's own story text (SS-106): page
   * text, the title, cover text, the dedication or a suggestion. The flag
   * holds the category, the field, the page (if any) and the time, never the
   * text. Written by the data-access layer when a save, or the release gate
   * before print or publish, finds something with the local text checks (no
   * vendor). Whoever works on the book's content, with VPC.
   */
  "storyText.flag": BookResource;
  /**
   * Keep a personal-information flag on the book's story text for a private
   * print only (SS-173): the parent says the words may stay in the copy
   * shipped to the family. Never covers share links, the gallery or any
   * public copy. Which flags a parent may keep (personal information only,
   * never a child-safety, escalated or staff-decided flag, never under a
   * review hold) lives in packages/db reviewRules.ts. The family's parent
   * only, behind the grown-up PIN.
   */
  "storyText.keepForPrivatePrint": BookResource;
  /**
   * Store an AI version of the page's picture (SS-86): a released, labelled
   * Magic Polish output (SS-83), next to the child's original, which it never
   * replaces. Never chosen on save. Whoever may change the page, with VPC and
   * the family's ai_features consent.
   */
  "aiVersion.save": PageResource;
  /**
   * Put one of the page's AI versions in the book in place of the original
   * (SS-86). The original stays stored. Whoever may change the page, with
   * VPC and the family's ai_features consent.
   */
  "aiVersion.choose": PageResource;
  /**
   * One-tap undo (SS-86): put the child's original back in the book. Whoever
   * may change the page, with VPC; never gated on ai_features, so undo works
   * after the parent turns the AI helpers off.
   */
  "aiVersion.keepOriginal": PageResource;
  /** See the page's AI versions, their labels and which one is in the book (SS-86). Whoever may read the book. */
  "aiVersion.read": PageResource;
  /**
   * Ask for Magic Polish on the page's picture (SS-83): queue one request
   * that starts from the child's own drawing (the page's current original).
   * The same people as `aiVersion.save`, with VPC and the family's
   * ai_features consent. The AI job re-checks everything when it runs.
   */
  "magicPolish.request": PageResource;
  /**
   * Run a queued Magic Polish request (SS-83): read the page's original,
   * call the AI client, log AI use, record flags, store and moderate the AI
   * versions. The AI job only, and only while the family has VPC and the
   * ai_features consent.
   */
  "magicPolish.run": PageResource;
  /**
   * Close a queued Magic Polish request the AI job may not run (SS-83: the
   * family withdrew consent, or the page changed), so the page can be asked
   * again. Reads and processes no child data: it only marks the request
   * failed, so it needs no consent. The AI job only.
   */
  "magicPolish.cancel": PageResource;

  /**
   * Open the book's live editing room (SS-121): a WebSocket to the book's
   * Durable Object, which holds its Yjs document and sends every change.
   * Whoever may read the book, except staff (they review through
   * `staffReview.viewContext`) and jobs, with VPC (the room processes the
   * children's words live). Closed while the family is on legal hold.
   * Checked at every upgrade and again while connected.
   */
  "bookRoom.join": BookRoomResource;
  /**
   * Send changes to the book's live document (SS-121). Whoever may work on
   * the book's content (`page.create`'s people: the family's parents,
   * contributing children, invited co-authors), with VPC, never on legal
   * hold. Someone who may join but not edit only sees the changes.
   */
  "bookRoom.edit": BookRoomResource;
  /**
   * Wipe the live editing rooms (Durable Object storage: the Yjs document
   * and its snapshots) of books and pages that were already deleted from D1
   * (SS-121). The outbox holds book and page IDs only. The retention job only.
   */
  "bookRoom.purge": DatabaseResource;

  "asset.read": AssetResource;
  "asset.upload": BookResource;
  "asset.delete": AssetResource;
  /**
   * Run image moderation on an asset that was just stored (SS-107): sends
   * its bytes to the moderation vendor and records the outcome. Whoever made
   * it, or the family's parent. Needs VPC (childDataActions).
   */
  "asset.moderate": AssetResource;
  /**
   * See the family's character library (SS-75): the drawings saved to reuse
   * on any page of the family's books, with signed URLs to their pictures.
   * The family's parents and children only, never an invited co-author.
   */
  "character.list": FamilyResource;
  /**
   * Save a drawing, or part of one, to the family's character library
   * (SS-75). The family's parents and children only; it stores a child's
   * drawing, so VPC first. Removing one is `asset.delete` on its picture.
   */
  "character.create": FamilyResource;

  "order.list": FamilyResource;
  "order.create": FamilyResource;
  "order.read": OrderResource;

  "message.send": MessageResource;

  /** See the staff moderation and print-QA queue (SS-110): IDs, categories and times only. Staff only. */
  "staffQueue.review": StaffQueueResource;
  /**
   * Read a queued book's flagged text and pages live from the book, for a
   * review decision (SS-110). Nothing is copied into the flag; every view is
   * audited. Staff only, and only while the book is under staff review.
   */
  "staffReview.viewContext": BookResource;
  /**
   * Decide a queued flag or a held book (SS-110): approve, block, request a
   * change or escalate, with a reason code, audited. Staff only, and only
   * while the book is under staff review.
   */
  "staffReview.decide": BookResource;
  /**
   * Open the staff admin surface (SS-171): the signed-in staff account page
   * and, with SS-110, the review queue. Staff only. The staff session layer
   * (`getStaffActor`) builds the admin actor; this is the check its pages run.
   */
  "staffArea.enter": StaffQueueResource;
  /**
   * Start the god view (SS-190): look up a family's parent and view the app
   * as them, or as one of the family's children, with a written reason. Staff
   * only. The view itself is view-only (`staffViewActions` in ./can.ts), and
   * every start, end and page viewed is in the staff view trail.
   */
  "staffView.start": FamilyResource;

  /**
   * Render a book's print files (SS-97): load its pages, drawings and cover
   * for one print job, and store the interior and cover PDFs. Also renders
   * the parent's screen PDF of the book (SS-104), from the same pages. The print job
   * only, and only while the family has VPC. The data-access layer also
   * requires an approved book with no open flag, review hold or legal hold.
   */
  "printJob.render": BookResource;

  /** Export the whole database to the private backup bucket (SS-35). The backup job only. */
  "database.backup": DatabaseResource;
  /**
   * Delete the R2 objects of rows that were already deleted (SS-66): the
   * media deletion queue holds R2 keys only, no family. The retention job only.
   */
  "media.purge": DatabaseResource;
  /** Delete expired AI rate-limit windows (SS-34): IDs and counts only. The retention job only. */
  "aiQuota.purgeExpired": DatabaseResource;
  /**
   * Delete a family's data whose retention period has run out (SS-115): raw
   * uploads, untouched drafts, the child data and books of an inactive
   * account, resolved moderation flags. The retention job only, whatever the
   * family's consents: deleting is never gated on consent.
   */
  "retention.purgeFamilyData": FamilyResource;
  /**
   * Record, and email, a warning before a retention deletion (SS-115): a
   * draft about to be deleted, an account about to be cleared. The
   * retention job only.
   */
  "retention.warnFamily": FamilyResource;
  /**
   * Delete a family's narration recordings once narration is off (SS-115).
   * The retention job only, and only while the family has no `narration`
   * consent.
   */
  "retention.purgeNarration": FamilyResource;
  /**
   * Delete expired sign-in records (SS-115): parent sessions and
   * verification tokens past their expiry, kid-mode sessions with no parent
   * session, grown-up unlocks past their expiry, and PIN attempts older than
   * their rate-limit window. IDs and times only. The retention job only.
   */
  "retention.purgeSessions": DatabaseResource;
  /**
   * Read the family's retention warnings on the parent dashboard (SS-115):
   * which drafts will be deleted, and when. The family's parents.
   */
  "retentionNotice.read": FamilyResource;
  /**
   * Delete expired staff sign-in records (SS-171): staff sessions and
   * one-time challenges past their expiry, enrollment links that ran out,
   * staff accounts disabled or never enrolled for 30 days, and staff
   * sign-in audit events older than a year; and the staff view trail
   * (SS-190) a year after each view ended. No family data. The retention
   * job only.
   */
  "retention.purgeStaffAuth": DatabaseResource;
  /**
   * Finish a parent's whole-account deletion that couldn't run when it was
   * asked for (SS-165): the family was on legal hold then, or the request
   * failed part way. The retention job only, on any family: a recorded
   * deletion request is never gated on consent.
   */
  "retention.deleteAccount": FamilyResource;
  /**
   * Delete what a closed account kept (SS-165): its consent records and audit
   * log 3 years after closing, its order records after 7 years, and then the
   * empty family row. The retention job only.
   */
  "retention.purgeClosedAccount": FamilyResource;

  /**
   * See a family's legal holds (SS-167): which reason codes, set by whom,
   * when they expire. Staff only; never the family, so a parent can't learn
   * that a report was made.
   */
  "legalHold.read": FamilyResource;
  /** List every active legal hold, to review expiries (SS-167). Staff only. */
  "legalHold.list": StaffQueueResource;
  /**
   * Put a family on legal hold, or extend a hold (SS-167): every deletion of
   * the family's data pauses until it ends. A reason code and an expiry, no
   * free text. Staff only.
   */
  "legalHold.set": FamilyResource;
  /** End a family's hold before it expires, with a closed clear reason (SS-167). Staff only. */
  "legalHold.clear": FamilyResource;
  /**
   * End a family's holds that have expired (SS-167), so the deletions they
   * paused resume. The retention job only.
   */
  "legalHold.expire": FamilyResource;
  /**
   * Delete the records of holds that ended 3 years ago (SS-167): IDs, codes
   * and dates, no content. The retention job only.
   */
  "legalHold.purgeRecords": DatabaseResource;
  /**
   * Delete the parents' download ZIPs (SS-166) that were downloaded or are
   * 24 hours old, with their R2 objects. The retention job only.
   */
  "retention.purgeDataExports": DatabaseResource;
  /**
   * Delete the parents' screen PDFs of books (SS-104) that are 24 hours old,
   * out of date (the book changed or is no longer approved) or failed, with
   * their R2 objects. The retention job only.
   */
  "retention.purgeBookPdfs": DatabaseResource;
  /** Delete share links that ran out or were turned off (SS-103). Retention job only. */
  "retention.purgeShareLinks": DatabaseResource;
  /**
   * Delete parents' contacts at the email provider (SS-180, Plunk), with
   * the email and event records the provider keeps on them: a deleted
   * account's addresses, and any address with no email for 24 months. The
   * retention job only.
   */
  "retention.deleteEmailContacts": DatabaseResource;
  /**
   * Delete waitlist addresses past their period (SS-45): never confirmed
   * after 7 days, confirmed 24 months ago, and confirmation links that ran
   * out. Parents' addresses only, no family data. The retention job only.
   * Nobody, staff included, has an action that reads the list.
   */
  "retention.purgeWaitlist": DatabaseResource;
}

export type Action = keyof ActionResourceMap;

export type ResourceFor<A extends Action> = ActionResourceMap[A];

const actionList = {
  "family.read": true,
  "family.listShareLinks": true,
  "family.update": true,
  "family.delete": true,
  "consent.read": true,
  "consent.record": true,
  "consent.grantSeparate": true,
  "address.read": true,
  "address.manage": true,
  "auditLog.read": true,
  "childData.review": true,
  "childData.export": true,
  "childData.remindWithdrawn": true,
  "childData.purgeWithdrawn": true,
  "grownUpPin.set": true,
  "grownUpPin.unlock": true,
  "childProfile.list": true,
  "childProfile.create": true,
  "childProfile.read": true,
  "childProfile.update": true,
  "childProfile.delete": true,
  "childProfile.signIn": true,
  "childProfile.setAiLevel": true,
  "book.list": true,
  "book.create": true,
  "book.read": true,
  "book.update": true,
  "book.delete": true,
  "book.submitForReview": true,
  "book.passTurn": true,
  "book.approve": true,
  "book.downloadPdf": true,
  "book.createShareLink": true,
  "book.listShareLinks": true,
  "book.revokeShareLink": true,
  "book.viewShared": true,
  "book.publishToGallery": true,
  "book.inviteCoAuthor": true,
  "book.removeContributor": true,
  "book.addContributor": true,
  "book.setMode": true,
  "book.useParentPlanner": true,
  "page.useParentWritingHelp": true,
  "page.read": true,
  "page.create": true,
  "page.update": true,
  "page.write": true,
  "page.illustrate": true,
  "page.delete": true,
  "page.reassignCredit": true,
  "page.dictate": true,
  "page.scribe": true,
  "suggestion.create": true,
  "suggestion.read": true,
  "suggestion.decide": true,
  "aiQuota.consume": true,
  "aiAccess.read": true,
  "aiUse.record": true,
  "aiModeration.flag": true,
  "storyText.flag": true,
  "storyText.keepForPrivatePrint": true,
  "aiVersion.save": true,
  "aiVersion.choose": true,
  "aiVersion.keepOriginal": true,
  "aiVersion.read": true,
  "magicPolish.request": true,
  "magicPolish.run": true,
  "magicPolish.cancel": true,
  "bookRoom.join": true,
  "bookRoom.edit": true,
  "bookRoom.purge": true,
  "asset.read": true,
  "asset.upload": true,
  "asset.delete": true,
  "asset.moderate": true,
  "character.list": true,
  "character.create": true,
  "order.list": true,
  "order.create": true,
  "order.read": true,
  "message.send": true,
  "staffQueue.review": true,
  "staffReview.viewContext": true,
  "staffReview.decide": true,
  "staffArea.enter": true,
  "staffView.start": true,
  "printJob.render": true,
  "database.backup": true,
  "media.purge": true,
  "aiQuota.purgeExpired": true,
  "retention.purgeFamilyData": true,
  "retention.warnFamily": true,
  "retention.purgeNarration": true,
  "retention.purgeSessions": true,
  "retentionNotice.read": true,
  "retention.purgeStaffAuth": true,
  "retention.deleteAccount": true,
  "retention.purgeClosedAccount": true,
  "legalHold.read": true,
  "legalHold.list": true,
  "legalHold.set": true,
  "legalHold.clear": true,
  "legalHold.expire": true,
  "legalHold.purgeRecords": true,
  "retention.purgeDataExports": true,
  "retention.purgeBookPdfs": true,
  "retention.purgeShareLinks": true,
  "retention.deleteEmailContacts": true,
  "retention.purgeWaitlist": true,
} satisfies Record<Action, true>;

/** All actions, for tests and audit metadata. */
export const actions = Object.keys(actionList) as Action[];

export function isAction(value: string): value is Action {
  return Object.hasOwn(actionList, value);
}
