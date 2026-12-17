// AI text moderation (SS-159). See textModerator.ts and docs/ai-gateway.md.
export { atLeast, moderationSeverities, textModerationCategories, type ModerationSeverity, type TextModerationCategory } from "./categories";
export { ClassifierError, createGatewayTextClassifier, type ClassifierVerdict, type GatewayTextClassifierDeps, type TextClassifier } from "./classifier";
export { safeTextFallback, safeTextFallbacks } from "./fallbacks";
export { maxScannedTextLength, scanText, type TextScan } from "./scan";
export { createTextModerator, type TextModeratorOptions } from "./textModerator";
export type { Finding } from "./unsafeContent";
export { wordList, type WordListEntry } from "./wordList";
export * from "./image";
