import type { FlagEvaluator } from "@storybook-studio/flags";
import type { Logger } from "@storybook-studio/observability";
import { aiFeatureFlags, aiKillSwitchFlag, createAiAccessCheck, type AiLevelRead } from "./access";
import { createAiClient, type AiClient } from "./client";
import { readAiGatewayConfig } from "./config";
import type { AiFeature } from "./features";
import type { AiFlagRecorder, AiModerator, AiRateLimiter, AiUseRecorder } from "./hooks";
import type { TextModerationCategory } from "./moderation/categories";
import type { TextClassifier } from "./moderation/classifier";
import { createTextModerator } from "./moderation/textModerator";
import { createGatewayImageClassifier, defaultImageModerationProvider } from "./moderation/image/classifier";
import { createImageModerator, unavailableImageModerator, type ImageModerator } from "./moderation/image/moderator";
import { createOutputModerator } from "./moderation/image/output";
import { isDemoProvider, isProviderAllowed, vendorTerms, type AiProviderId, type VendorTerms } from "./providers";
import { createGatewaySpeechTranscriber, createSpeechToText, unavailableSpeechToText, type SpeechToText } from "./speech";

// The one way a boundary builds the AI client (SS-82). Every AI endpoint
// (SS-77, SS-78, SS-80, SS-83...) calls `createServerAiClient` with the
// data-access functions bound to the verified session, so each call gets the
// same server-side checks:
//
//   - the access check: the AI level from D1 (`getAiLevelForPage`, through
//     the policy layer: VPC, ai_features consent, may change the page), the
//     scope check, and the flags, which can only turn AI off;
//   - the rate limiter: D1's per-family and per-child quota (`consumeAiQuota`);
//   - moderation (SS-159): `createTextModerator` on every output, local
//     checks plus the classifier when one is passed (none until a vendor is
//     signed, SS-116); image output through the image moderator (SS-107),
//     which says `unavailable` until Azure AI Content Safety is signed,
//     allowlisted and its flag is on, so every AI image is withheld until
//     then; audio is only read-back's (SS-78), released when the words it
//     speaks pass the text moderator;
//   - the moderation-flag record for the admin review queue
//     (`recordAiModerationFlag`, SS-110 reads it);
//   - the AI-use log: one row per output the model returned (`recordAiUse`).
//
// The data-access functions come in as plain functions so this package
// doesn't depend on packages/db. Flags are all off until SS-169 and no
// provider is enabled (SS-116), so no output is released yet. Any missing
// piece refuses or withholds (fail closed).

/** The data-access functions the client needs, bound to `{ db, actor }` by the boundary. */
export interface AiDataAccess {
  /** `getAiLevelForPage(access, input)` from @storybook-studio/db/access. */
  readonly getAiLevelForPage: (input: { readonly pageId: string }) => Promise<AiLevelRead>;
  /** `consumeAiQuota(access, input)` from @storybook-studio/db/access. */
  readonly consumeAiQuota: (input: { readonly pageId: string; readonly units: number }) => Promise<{ readonly allowed: boolean }>;
  /** `recordAiUse(access, input)` from @storybook-studio/db/access. */
  readonly recordAiUse: (input: {
    readonly pageId: string;
    readonly feature: AiFeature;
    readonly provider: string;
    readonly model: string;
    readonly occurredAt: Date;
  }) => Promise<void>;
  /** `recordAiModerationFlag(access, input)` from @storybook-studio/db/access. */
  readonly recordAiModerationFlag: (input: {
    readonly pageId: string;
    readonly feature: AiFeature;
    readonly category: TextModerationCategory;
    readonly flaggedAt: Date;
  }) => Promise<void>;
}

export interface ServerAiClientDeps {
  /** The Worker's env: APP_ENV and the AI_GATEWAY_* vars and secrets (readAiGatewayConfig). */
  readonly env: Readonly<Record<string, unknown>>;
  /** From `createFlagEvaluatorFromEnv(env, provider)`. Null refuses every call. */
  readonly flags: FlagEvaluator | null;
  readonly data: AiDataAccess;
  /**
   * The model-based moderation step (`createGatewayTextClassifier`), or null.
   * Null until a classifier vendor's terms are signed (SS-116): the local
   * checks then stand alone.
   */
  readonly classifier?: TextClassifier | null;
  /** For tests only; production always uses `createTextModerator` and the image moderator. */
  readonly moderator?: AiModerator;
  /**
   * For tests only; production builds it from the env and the flags
   * (`createGatewayImageClassifier`, `createImageModerator`).
   */
  readonly imageModerator?: ImageModerator;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
  readonly logger?: Logger;
  /** For tests only; production always uses the committed registry. */
  readonly registry?: Readonly<Record<AiProviderId, VendorTerms>>;
}

/** D1's quota as the client's limiter. Anything but an explicit `allowed: true` counts as over the limit. */
export function d1RateLimiter(data: Pick<AiDataAccess, "consumeAiQuota">): AiRateLimiter {
  return {
    consume: async (call, units) => (await data.consumeAiQuota({ pageId: call.pageId, units })).allowed === true,
  };
}

/** D1's per-book AI-use log as the client's recorder. A failed write throws, so the output is withheld. */
export function d1UseRecorder(data: Pick<AiDataAccess, "recordAiUse">): AiUseRecorder {
  return {
    record: (entry) =>
      data.recordAiUse({ pageId: entry.pageId, feature: entry.feature, provider: entry.provider, model: entry.model, occurredAt: entry.at }),
  };
}

/** D1's `moderation_flag` table as the client's flag record. A failed write throws, so the output is withheld. */
export function d1FlagRecorder(data: Pick<AiDataAccess, "recordAiModerationFlag">): AiFlagRecorder {
  return {
    record: (entry) =>
      data.recordAiModerationFlag({ pageId: entry.pageId, feature: entry.feature, category: entry.category, flaggedAt: entry.at }),
  };
}

/**
 * The image moderator for this Worker (SS-107): the gateway classifier for
 * the signed, allowlisted vendor and the `image-moderation` flag. Null when
 * no vendor is configured here (today, everywhere): then there is nothing to
 * check with, so callers skip reading the image at all, and anything that
 * must pass moderation stays hidden.
 */
export function serverImageModerator(deps: {
  readonly env: Readonly<Record<string, unknown>>;
  readonly flags: FlagEvaluator | null;
  readonly fetch?: typeof fetch;
  readonly logger?: Logger;
  readonly registry?: Readonly<Record<AiProviderId, VendorTerms>>;
}): ImageModerator | null {
  const classifier = createGatewayImageClassifier({
    config: readAiGatewayConfig(deps.env),
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    ...(deps.logger === undefined ? {} : { logger: deps.logger }),
    ...(deps.registry === undefined ? {} : { registry: deps.registry }),
  });
  if (classifier === null) return null;
  return createImageModerator({ classifier, flags: deps.flags, ...(deps.logger === undefined ? {} : { logger: deps.logger }) });
}

/**
 * Voice typing for a Worker (SS-72): the gateway's Azure AI Speech
 * transcriber (null until the vendor is signed and allowlisted) and the
 * `voice-to-text` flag. Not the AI client: voice typing isn't an AI helper,
 * so no AI level, kill switch or AI quota applies (user decision
 * 2026-12-19). The boundary checks consent and logs use.
 */
export function serverSpeechToText(deps: {
  readonly env: Readonly<Record<string, unknown>>;
  readonly flags: FlagEvaluator | null;
  readonly fetch?: typeof fetch;
  readonly logger?: Logger;
  readonly registry?: Readonly<Record<AiProviderId, VendorTerms>>;
}): SpeechToText {
  const transcriber = createGatewaySpeechTranscriber({
    config: readAiGatewayConfig(deps.env),
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    ...(deps.logger === undefined ? {} : { logger: deps.logger }),
    ...(deps.registry === undefined ? {} : { registry: deps.registry }),
  });
  if (transcriber === null) return unavailableSpeechToText;
  return createSpeechToText({ transcriber, flags: deps.flags, ...(deps.logger === undefined ? {} : { logger: deps.logger }) });
}

/**
 * Whether an AI helper is switched on for a family in this Worker (SS-78):
 * the gateway is configured, the helper's provider is on the allowlist with
 * signed terms, and the `ai-helpers` kill switch and the helper's own flag
 * are on. Display only, so the editor doesn't show a button that can't work
 * (read-back and the word helper stay hidden until their vendor is signed);
 * the AI client checks all of it again on every call. Any failure: off.
 */
export async function aiHelperOpen(deps: {
  readonly env: Readonly<Record<string, unknown>>;
  readonly flags: FlagEvaluator | null;
  readonly feature: AiFeature;
  readonly provider: string;
  readonly familyId: string;
  readonly registry?: Readonly<Record<AiProviderId, VendorTerms>>;
}): Promise<boolean> {
  const config = readAiGatewayConfig(deps.env);
  if (config === null || deps.flags === null) return false;
  if (!isProviderAllowed(deps.provider, config, deps.registry ?? vendorTerms)) return false;
  try {
    const [killSwitchOn, featureOn] = await Promise.all([
      deps.flags.isEnabled(aiKillSwitchFlag, deps.familyId),
      deps.flags.isEnabled(aiFeatureFlags[deps.feature], deps.familyId),
    ]);
    return killSwitchOn === true && featureOn === true;
  } catch {
    return false;
  }
}

/**
 * Whether this Worker is in AI demo mode (SS-199): the gateway is configured
 * and at least one unsigned provider is on the dev or staging demo list. The
 * screens that call an AI feature show "Demo: synthetic data only" while it
 * is. Always false in production and locally.
 */
export function aiDemoMode(env: Readonly<Record<string, unknown>>, registry: Readonly<Record<AiProviderId, VendorTerms>> = vendorTerms): boolean {
  const config = readAiGatewayConfig(env);
  if (config === null) return false;
  return [...config.demoProviders].some((provider) => isDemoProvider(provider, config, registry));
}

/**
 * Whether image moderation here would send pictures to a vendor through demo
 * mode (SS-199): dev or staging with the image moderation vendor (Azure AI
 * Content Safety) unsigned and on the demo list. Image moderation runs on
 * drawings and uploads whatever the child's AI level, so screens where
 * pictures are saved or checked show the demo notice while this is true.
 * Always false in production and locally.
 */
export function imageModerationDemoMode(
  env: Readonly<Record<string, unknown>>,
  registry: Readonly<Record<AiProviderId, VendorTerms>> = vendorTerms,
): boolean {
  const config = readAiGatewayConfig(env);
  if (config === null) return false;
  return isDemoProvider(defaultImageModerationProvider, config, registry);
}

export function createServerAiClient(deps: ServerAiClientDeps): AiClient {
  const accessCheck = createAiAccessCheck({
    readAiLevel: (call) => deps.data.getAiLevelForPage({ pageId: call.pageId }),
    flags: deps.flags,
    ...(deps.logger === undefined ? {} : { logger: deps.logger }),
  });
  return createAiClient({
    config: readAiGatewayConfig(deps.env),
    accessCheck,
    rateLimiter: d1RateLimiter(deps.data),
    moderator:
      deps.moderator ??
      createOutputModerator({
        text: createTextModerator({ classifier: deps.classifier ?? null }),
        image: deps.imageModerator ?? serverImageModerator(deps) ?? unavailableImageModerator,
      }),
    flagRecorder: d1FlagRecorder(deps.data),
    useRecorder: d1UseRecorder(deps.data),
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.logger === undefined ? {} : { logger: deps.logger }),
    ...(deps.registry === undefined ? {} : { registry: deps.registry }),
  });
}
