// Image moderation (SS-107). See moderator.ts and docs/image-moderation.md.
export {
  imageModerationCategories,
  imageModerationNotes,
  imageUnavailableReasons,
  maxModeratedImageBytes,
  moderatedImageTypes,
  type ImageClassifierVerdict,
  type ImageModerationCategory,
  type ImageModerationNote,
  type ImageModerationResult,
  type ImageToModerate,
  type ImageUnavailableReason,
  type ModeratedImageType,
} from "./categories";
export { azureContentSafetyPath, azureContentSafetyQuery, buildAzureImageBody, readAzureImageVerdict } from "./azure";
export { childSafetyImageCategories, decideImage, type AzureLevels } from "./decision";
export {
  createGatewayImageClassifier,
  defaultImageModerationProvider,
  ImageClassifierError,
  type GatewayImageClassifierDeps,
  type ImageClassifier,
} from "./classifier";
export {
  createImageModerator,
  imageModerationFlag,
  unavailableImageModerator,
  type ImageModerationScope,
  type ImageModerator,
  type ImageModeratorDeps,
} from "./moderator";
export { createOutputModerator, type OutputModeratorDeps } from "./output";
