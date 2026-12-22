// The shared authorization layer: can(actor, action, resource).
// Pure functions only. Data-access modules in packages/db load the resource
// attributes, call `decide`, and log denials to audit_log.
export type { Actor, AdminActor, ChildActor, ParentActor, StaffViewMark, SystemActor, VisitorActor } from "./actors";
export { actions, isAction, type Action, type ActionResourceMap, type ResourceFor } from "./actions";
export { can, childDataActions, decide, isStaffView, staffViewActions, systemJobActions, visitorActions } from "./can";
export {
  disclosures,
  isSeparateConsentPurpose,
  separateConsentPurposes,
  separateConsentsFor,
  separateConsentToggles,
  type Disclosure,
  type IntegralDisclosure,
  type ProhibitedDisclosure,
  type SeparateConsentPurpose,
  type SeparateDisclosure,
} from "./disclosures";
export {
  accountDeletionGraceDays,
  accountDeletionKeeps,
  daysToMs,
  minimumWarningDays,
  retentionPeriods,
  parentRecordSchedule,
  retentionSchedule,
  withdrawalGraceDays,
  withdrawalReminderDays,
  type AccountDeletionKeep,
  type RetentionRow,
} from "./retention";
export { staffAuthPeriods, staffRetentionSchedule } from "./staffRetention";
export { waitlistPeriods, waitlistRetentionSchedule } from "./waitlist";
export {
  isLegalHoldReasonCode,
  legalHoldMaximumDays,
  legalHoldReasonCodes,
  legalHoldRecordDays,
  legalHoldStaffClearReasons,
  legalHoldTerms,
  type LegalHoldReasonCode,
  type LegalHoldStaffClearReason,
  type LegalHoldTerms,
} from "./legalHold";
export { allow, deny, denyReasons, type Decision, type DenyReason } from "./decision";
export { relationTo, type Relation } from "./relation";
export {
  consentPurposes,
  contributorRoles,
  familyOf,
  type ChildRole,
  type ContributorRole,
  type AssetResource,
  type BookResource,
  type BookRoomResource,
  type ChildProfileResource,
  type DatabaseResource,
  type ConsentPurpose,
  type FamilyResource,
  type FamilyScope,
  type MessageResource,
  type OrderResource,
  type PageResource,
  type PersonRef,
  type Resource,
  type SharedBookResource,
  type ShareLinkState,
  type StaffQueueResource,
} from "./resources";
