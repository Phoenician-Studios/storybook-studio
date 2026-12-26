// The server-side AI client (SS-34). Server code only: a test fails if a
// client component imports this package or any file outside it calls an AI
// provider. See this package's CLAUDE.md and docs/ai-gateway.md.
export { aiFeatureFlags, aiKillSwitchFlag, createAiAccessCheck, type AiAccessCheckDeps, type AiLevelRead } from "./access";
export { childInputSchema, createAiClient, type AiClient, type AiClientDeps, type AiRunRequest, type ChildInput, type LabeledAiOutput } from "./client";
export { deployedEnvironments, demoEnvironments, isDemoEnvironment, readAiGatewayConfig, type AiGatewayConfig, type DeployedEnvironment } from "./config";
export { aiRefusalReasons, AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError, type AiRefusalReason } from "./errors";
export { aiFeatures, aiFeatureSpecs, aiLevelAllows, aiLevels, type AiFeature, type AiFeatureSpec, type AiLevel, type AiOutputKind } from "./features";
export { buildGatewayRequest, gatewayContentTypes, gatewayOrigin, isSafeProviderPath, type GatewayContentType, type GatewayPurpose, type GatewayRequest } from "./gateway";
export {
  blockAllModerator,
  denyAllAccessCheck,
  unavailableFlagRecorder,
  unavailableUseRecorder,
  type AiAccessCheck,
  type AiAccessDecision,
  type AiCallContext,
  type AiFlagRecorder,
  type AiModerationFlagEntry,
  type AiModerator,
  type AiOutputContent,
  type AiRateLimiter,
  type AiSourceInput,
  type AiUseEntry,
  type AiUseRecorder,
  type ModerationVerdict,
} from "./hooks";
export { aiOutputLabel, type AiOutputLabel, type AiProvenance } from "./labels";
export {
  aiProviderIds,
  isAiProviderId,
  isDemoProvider,
  isDemoProviderAllowed,
  isProviderAllowed,
  isProviderEnabled,
  termsCleared,
  vendorTerms,
  type AiProviderId,
  type ProviderGates,
  type VendorTerms,
} from "./providers";
export { bindingRateLimiter, rateLimitKeys, withinRateLimits, type RateLimitBinding } from "./rateLimits";
export * from "./moderation";
export {
  aiDemoMode,
  aiHelperOpen,
  imageModerationDemoMode,
  createServerAiClient,
  d1FlagRecorder,
  d1RateLimiter,
  d1UseRecorder,
  serverImageModerator,
  serverSpeechToText,
  type AiDataAccess,
  type ServerAiClientDeps,
} from "./wiring";
export * from "./storyCoach";
export * from "./parentWritingHelp";
export * from "./pageIdeas";
export * from "./storylines";
export * from "./pageDraft";
export * from "./storyDraft";
export * from "./speech";
export * from "./readAloud";
export * from "./wordHelper";
export * from "./magicPolish";
export * from "./pagePicture";
