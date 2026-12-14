// Staff sign-in (SS-171). See ./staffAuth.ts and docs/staff-auth.md.
export { parseStaffAuthConfig, StaffAuthNotConfiguredError, type StaffAuthConfig } from "./config";
export {
  createStaffAuth,
  staffAuthBasePath,
  staffAuthPaths,
  staffCookiePath,
  staffCookiePrefixFor,
  staffMinPasswordLength,
  staffSessionTtlSeconds,
  type StaffAuth,
} from "./staffAuth";
export { getStaffActor, getStaffSession, type StaffSessionView } from "./session";
export {
  createStaffAccount,
  disableStaffAccount,
  isActiveStaffHandle,
  listStaffAccounts,
  removeStaffAccount,
  resetStaffEnrollment,
  staffHandlePattern,
  StaffAccountRefusedError,
  type StaffAccountRefusal,
  type StaffAccountStatus,
  type StaffAccountView,
  type StaffEnrollmentLink,
} from "./accounts";
export { completeStaffEnrollment, startStaffEnrollment, StaffEnrollmentRefusedError, type StaffEnrollmentSetup } from "./enrollment";
export { recoveryCodeCount } from "./recoveryCodes";
