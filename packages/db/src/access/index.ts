// Data-access modules: the only code that queries D1. Each function loads
// the attributes the policy needs, calls authorize() (which logs denials to
// audit_log), and only then reads or writes. Route handlers, server actions,
// Durable Objects and queue consumers call these, never Drizzle or D1.
export { createDatabase, type D1Client, type Database } from "./db";
export type { AccessContext } from "./context";
export { AccessDeniedError, InvalidInputError } from "./errors";
export {
  ageBands,
  aiLevels,
  childAvatars,
  childModes,
  createChildProfile,
  defaultAiLevelByMode,
  defaultAiLevelFor,
  getChildProfile,
  listChildProfiles,
  setChildAiLevel,
  type AgeBand,
  type AiLevel,
  type ChildAvatar,
  type ChildMode,
  type ChildProfileView,
  type NewChildProfile,
} from "./childProfiles";
export {
  listKidModeProfiles,
  maxSignInAttempts,
  signInChild,
  signInWindowMs,
  type ChildSignInResult,
  type KidModeProfile,
} from "./kidMode";
export {
  exitKidMode,
  getGrownUpPinStatus,
  grownUpPinPattern,
  grownUpUnlockTtlMs,
  grownUpWindowMs,
  isWeakGrownUpPin,
  lockGrownUpGate,
  maxGrownUpAttempts,
  setGrownUpPin,
  unlockGrownUpGate,
  type ExitKidModeResult,
  type GrownUpPinStatus,
  type GrownUpUnlockResult,
  type NewGrownUpPin,
  type SetGrownUpPinResult,
} from "./grownUpPin";
export { DeletionOnHoldError } from "./childDeletion";
export {
  purgeWithdrawnChildData,
  sendWithdrawalReminders,
  type WithdrawalPurgeResult,
  type WithdrawalReminderResult,
} from "./withdrawal";
export {
  deleteChildProfile,
  exportChildData,
  getChildDataOverview,
  type ChildDataExport,
  type ExportedChild,
  type ExportedPage,
  type AiUseEntry,
  type ChildBookView,
  type ChildDataOverview,
  type ChildDataView,
  type ChildProfileDeletion,
  type ChildUploadView,
  type PlannedSection,
} from "./childData";
export { createBook, getBook, listBooksSharedWithMe, listFamilyBooks, updateBookTitle, type BookView, type NewBook, type SavedBookView } from "./books";
export { listPages, updatePageText, type PageView, type SavedPageView } from "./pages";
export {
  ConsentVerificationError,
  getConsentStatus,
  listConsentHistory,
  recordParentalConsent,
  revokeParentalConsent,
  setSeparateConsent,
  type ConsentHistoryEntry,
  type ConsentMethod,
  type ConsentStatus,
  type ParentalConsentInput,
  type ParentalConsentView,
  type SeparateConsentChange,
  type VpcSubject,
  type VpcVerificationResult,
  type VpcVerifier,
} from "./consent";
export {
  backupDatabase,
  BackupExportError,
  backupKey,
  BackupNotConfiguredError,
  backupPrefix,
  backupRetentionDays,
  createD1ExportClient,
  pruneDatabaseBackups,
  type BackupBucket,
  type BackupContext,
  type BackupResult,
  type D1Export,
  type D1ExportClient,
  type D1ExportClientOptions,
} from "./backups";
export {
  createAssetUpload,
  issueAssetDownloadUrl,
  maxUploadBytes,
  mediaPathPrefix,
  MediaNotConfiguredError,
  rawUploadTtlMs,
  purgeDeletedMedia,
  readSignedMedia,
  signedUrlTtlMs,
  uploadContentTypes,
  uploadableKinds,
  writeSignedMedia,
  type MediaBucket,
  type MediaContext,
  type MediaDownload,
  type MediaObjectBody,
  type MediaRefusal,
  type MediaUpload,
  type NewUpload,
  type SignedUrl,
  type UploadableKind,
  type UploadBody,
  type UploadTicket,
} from "./media";
export {
  appEnvs,
  authBasePath,
  AuthNotConfiguredError,
  cookiePrefixFor,
  createParentAuth,
  getParentActor,
  getChildActor,
  getKidModeState,
  startKidMode,
  endChildSession,
  type KidModeState,
  minPasswordLength,
  parseParentAuthConfig,
  sessionTtlSeconds,
  verificationEmail,
  verificationTtlSeconds,
  type AppEnv,
  type EmailSender,
  type OutgoingEmail,
  type ParentAuth,
  type ParentAuthConfig,
} from "./auth";
export {
  aiQuotaLimits,
  aiQuotaWindowMs,
  aiQuotaWindowStart,
  consumeAiQuota,
  purgeExpiredAiQuota,
  type AiQuotaResult,
} from "./aiQuota";
export { getAiLevelForPage, type AiLevelForPage } from "./aiAccess";
export { recordAiUse, type AiUseFeature, type NewAiUse } from "./aiUse";
export { recordAiModerationFlag, type NewAiModerationFlag } from "./aiModeration";
export { aiUseFeatures, moderationCategories } from "../schema/enums";
export {
  checkDeletionWindow,
  keepDraft,
  listRetentionNotices,
  purgeExpiredSessions,
  purgeInactiveAccounts,
  purgeNarrationOff,
  purgeRawUploads,
  purgeResolvedModerationFlags,
  purgeUntouchedDrafts,
  recordRetentionWarnings,
  retentionWarningEmail,
  sendRetentionWarningEmails,
  type DeletionWindowStatus,
  type RetentionEmailResult,
  type RetentionNotice,
  type RetentionPurgeResult,
  type RetentionWarningResult,
  type SessionPurgeResult,
} from "./retention";
export {
  cleanCheck,
  rescanResolver,
  screenSuggestionText,
  storyTextFlagThreshold,
  type StoryTextCheck,
  type StoryTextField,
  type SuggestionText,
} from "./storyText";
export {
  maxBackBlurbLength,
  maxCoverTitleLength,
  maxDedicationLength,
  updateCoverText,
  type CoverTextChange,
  type CoverTextView,
} from "./cover";
export {
  approveBook,
  BookNeedsReviewError,
  checkBookForRelease,
  type PersonalInfoSpot,
  type ReleaseAction,
  type ReleaseCheck,
} from "./releaseGate";
export { moderationFields } from "../schema/enums";
