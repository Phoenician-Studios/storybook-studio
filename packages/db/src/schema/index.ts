// The D1 schema for the core data model (product plan §7).
// Import tables from here only inside data-access modules that call the
// policy layer; never from a route handler, server action, Durable Object or
// queue consumer (CLAUDE.md).
export * from "./enums";
export { family, parentUser, childProfile, address } from "./family";
export { book, asset, contributor, storyPlan, page, cover, theme, pageVersion } from "./book";
export { order, orderItem, printJob } from "./commerce";
export { moderationFlag, consentRecord, auditLog } from "./safety";
export { authSession, authAccount, authVerification } from "./auth";
export { childSession, childSignInAttempt } from "./kidMode";
export { grownUpUnlock, grownUpAttempt } from "./grownUpPin";
export { accountDeletion, emailContact, mediaDeletion, retentionWarning, withdrawalDeletion } from "./retention";
export { aiQuotaWindow, voiceQuotaWindow } from "./aiQuota";
export { aiUseLog } from "./aiUse";
export { aiVersion } from "./aiVersion";
export { magicPolishRequest } from "./magicPolish";
export { suggestion } from "./suggestion";
export { bookTurn } from "./bookTurn";
export { dataExport } from "./dataExport";
export { bookPdf } from "./bookPdf";
export { shareLink, shareLinkView } from "./shareLink";
export { bookRoomDeletion } from "./bookRoom";
export { legalHold, legalHoldEvent } from "./legalHold";
export { staffUser, staffAuthSession, staffAuthAccount, staffAuthVerification, staffTwoFactor, staffEnrollment, staffAuthEvent } from "./staff";
export { staffViewPage, staffViewSession } from "./staffView";
export { character } from "./character";
export { paperDrawing } from "./paperDrawing";
export { waitlistEntry } from "./waitlist";
