// The parent-only waitlist (SS-45). See ./waitlist.ts.
export { parseWaitlistConfig, WaitlistNotConfiguredError, type WaitlistConfig } from "./config";
export {
  checkWaitlistLeaveLink,
  confirmWaitlist,
  joinWaitlist,
  leaveWaitlist,
  purgeWaitlist,
  WaitlistBusyError,
  waitlistConfirmPath,
  waitlistEmail,
  waitlistLeavePath,
  type ConfirmWaitlistResult,
  type JoinWaitlistInput,
  type JoinWaitlistOutcome,
  type WaitlistPurgeResult,
} from "./waitlist";
