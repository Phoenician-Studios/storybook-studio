import type { FlagEvaluator } from "@storybook-studio/flags";
import type { Logger } from "@storybook-studio/observability";
import { createAiAccessCheck, type AiLevelRead } from "./access";
import { createAiClient, type AiClient } from "./client";
import { readAiGatewayConfig } from "./config";
import type { AiFeature } from "./features";
import { blockAllModerator, type AiModerator, type AiRateLimiter, type AiUseRecorder } from "./hooks";
import type { AiProviderId, VendorTerms } from "./providers";

// The one way a boundary builds the AI client (SS-82). Every AI endpoint
// (SS-77, SS-78, SS-80, SS-83...) calls `createServerAiClient` with the
// data-access functions bound to the verified session, so each call gets the
// same server-side checks:
//
//   - the access check: the AI level from D1 (`getAiLevelForPage`, through
//     the policy layer: VPC, ai_features consent, may change the page), the
//     scope check, and the flags, which can only turn AI off;
//   - the rate limiter: D1's per-family and per-child quota (`consumeAiQuota`);
//   - the AI-use log: one row per released output (`recordAiUse`).
//
// The data-access functions come in as plain functions so this package
// doesn't depend on packages/db. Moderation is blocked until SS-83 wires a
// vendor, so no output is released yet; flags are all off until SS-169. Any
// missing piece refuses or withholds (fail closed).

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
}

export interface ServerAiClientDeps {
  /** The Worker's env: APP_ENV and the AI_GATEWAY_* vars and secrets (readAiGatewayConfig). */
  readonly env: Readonly<Record<string, unknown>>;
  /** From `createFlagEvaluatorFromEnv(env, provider)`. Null refuses every call. */
  readonly flags: FlagEvaluator | null;
  readonly data: AiDataAccess;
  /** SS-83 passes the moderation vendor's moderator. Until then every output is blocked. */
  readonly moderator?: AiModerator;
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
    moderator: deps.moderator ?? blockAllModerator,
    useRecorder: d1UseRecorder(deps.data),
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.logger === undefined ? {} : { logger: deps.logger }),
    ...(deps.registry === undefined ? {} : { registry: deps.registry }),
  });
}
