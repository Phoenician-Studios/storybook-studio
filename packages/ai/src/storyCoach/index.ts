// Story Coach, the question coach (SS-77). See coach.ts and docs/ai-gateway.md.
export { askStoryCoach, coachStandDownPhrases, maxStoryCoachAttempts, type StoryCoachDeps, type StoryCoachInput, type StoryCoachResult } from "./coach";
export {
  checkCoachQuestion,
  coachQuestionRejections,
  maxCoachQuestionLength,
  maxCoachQuestionWords,
  type CoachQuestionCheck,
  type CoachQuestionRejection,
} from "./questionCheck";
export {
  readStoryCoachOutput,
  storyCoachBody,
  storyCoachNoAnswer,
  storyCoachInstructions,
  storyCoachModel,
  storyCoachPath,
  storyCoachProvider,
  storyCoachRequest,
  storyCoachUserTurn,
} from "./request";
