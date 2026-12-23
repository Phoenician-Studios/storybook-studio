// Parent-mode writing help (SS-80). See help.ts and docs/ai-gateway.md.
export {
  askParentWritingHelp,
  maxWritingHelpAttempts,
  maxWritingHelpPassageLength,
  type ParentWritingHelpDeps,
  type ParentWritingHelpInput,
  type ParentWritingHelpResult,
  type WritingHelpStandDownReason,
} from "./help";
export {
  checkWritingSuggestions,
  maxAnswerLength,
  maxSuggestionLength,
  writingSuggestionRejections,
  type WritingSuggestionCheck,
  type WritingSuggestionRejection,
} from "./suggestionCheck";
export {
  maxWritingSuggestions,
  parentWritingHelpBody,
  parentWritingHelpInstructions,
  parentWritingHelpLoveLine,
  parentWritingHelpModel,
  parentWritingHelpNoAnswer,
  parentWritingHelpPath,
  parentWritingHelpProvider,
  parentWritingHelpRequest,
  readParentWritingHelpOutput,
  writingHelpKinds,
  type WritingHelpKind,
} from "./request";
