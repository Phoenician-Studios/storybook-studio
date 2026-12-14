import { aiFeatureSpecs, type AiFeature } from "./features";
import type { AiCallContext, AiRateLimiter } from "./hooks";

// Per-family and per-child AI rate limits (SS-34). Each feature call uses
// `rateLimitCost` units (features.ts). The limits themselves live with the
// counter: today D1 (`aiQuotaLimits` in @storybook-studio/db/access: 60 units
// a minute per family, 20 per child), wired by the boundary as an
// `AiRateLimiter`. AI Gateway's gateway-wide limit (300 requests a minute on
// each gateway) is the backstop.
//
// The Workers Rate Limiting binding was not used: its price isn't stated in
// Cloudflare's docs, its window is 10 or 60 seconds only, and it counts per
// Cloudflare location (approximate), so it can't hold a per-child quota.
// `bindingRateLimiter` keeps the option open.

/** True when the call fits under every limit that applies. Any limiter failure counts as over the limit (fail closed). */
export async function withinRateLimits(limiter: AiRateLimiter, feature: AiFeature, context: AiCallContext): Promise<boolean> {
  try {
    return (await limiter.consume(context, aiFeatureSpecs[feature].rateLimitCost)) === true;
  } catch {
    return false;
  }
}

/** Shape of the Workers Rate Limiting binding (`ratelimits` in wrangler.jsonc). */
export interface RateLimitBinding {
  limit(options: { key: string; delta?: number }): Promise<{ success: boolean }>;
}

/** Rate-limit keys use opaque IDs only, prefixed by scope so they can't collide. */
export function rateLimitKeys(familyId: string, childProfileId: string | null): { family: string; child: string | null } {
  return { family: `family:${familyId}`, child: childProfileId === null ? null : `child:${childProfileId}` };
}

/** An `AiRateLimiter` over two Workers Rate Limiting bindings (one per scope). Not wired today. */
export function bindingRateLimiter(bindings: { readonly perFamily: RateLimitBinding; readonly perChild: RateLimitBinding }): AiRateLimiter {
  return {
    async consume(context, units) {
      const keys = rateLimitKeys(context.familyId, context.childProfileId);
      if (keys.child !== null && !(await bindings.perChild.limit({ key: keys.child, delta: units })).success) return false;
      return (await bindings.perFamily.limit({ key: keys.family, delta: units })).success;
    },
  };
}
