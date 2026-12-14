// Data-access modules: the only code that queries D1. Each function loads
// the attributes the policy needs, calls authorize() (which logs denials to
// audit_log), and only then reads or writes. Route handlers, server actions,
// Durable Objects and queue consumers call these, never Drizzle or D1.
export { createDatabase, type D1Client, type Database } from "./db";
export type { AccessContext } from "./context";
export { AccessDeniedError, InvalidInputError } from "./errors";
export { createChildProfile, getChildProfile, listChildProfiles, type ChildProfileView, type NewChildProfile } from "./childProfiles";
export { createBook, getBook, listBooksSharedWithMe, listFamilyBooks, updateBookTitle, type BookView, type NewBook } from "./books";
export { listPages, updatePageText, type PageView } from "./pages";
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
