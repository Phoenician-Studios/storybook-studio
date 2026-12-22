// The local text checks (SS-159), shared since SS-106 by AI output moderation
// (packages/ai) and the story-text filters (packages/db). Pure functions: no
// I/O, no vendor, no logging. See ../CLAUDE.md.
export {
  atLeast,
  maxSeverity,
  moderationSeverities,
  textModerationCategories,
  type ModerationSeverity,
  type TextModerationCategory,
} from "./categories";
export { maskedText, maskPersonalInfo } from "./mask";
export { maxScannedTextLength, scanText, type TextScan } from "./scan";
export type { Finding } from "./unsafeContent";
export { wordList, type WordListEntry } from "./wordList";
