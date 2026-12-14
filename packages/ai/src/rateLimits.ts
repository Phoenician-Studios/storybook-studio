import { aiFeatureSpecs, type AiFeature } from "./features";
import type { AiRateLimiters } from "./hooks";

// Per-family and per-child AI rate limits (SS-34). Each feature call uses
// `rateLimitCost` units (features.ts). The limits are interim product choices
// that keep a family's use, and our vendor spend, bounded; tune them with
// real usage. The Workers Rate Limiting binding supports periods of 10 or 60
// seconds only, and counts per Cloudflare location (approximate), so the
// gateway-wide limit on each AI Gateway (300 requests a minute, sliding) is
// the hard backstop.
//
// A child's calls count against both the child and the family. A parent's
// own calls (parent mode, no child) count against the family only.

export interface RateLimitSetting {
  readonly limit: number;
  readonly period: 10 | 60;
}

export const aiRateLimitSettings: Readonly<{ perFamily: RateLimitSetting; perChild: RateLimitSetting }> = {
  perFamily: { limit: 60, period: 60 },
  perChild: { limit: 20, period: 60 },
};

/** Rate-limit keys use opaque IDs only, prefixed by scope so they can't collide. */
export function rateLimitKeys(familyId: string, childProfileId: string | null): { family: string; child: string | null } {
  return { family: `family:${familyId}`, child: childProfileId === null ? null : `child:${childProfileId}` };
}

/** True when the call fits under every limit that applies. Any limiter failure counts as over the limit. */
export async function withinRateLimits(
  limiters: AiRateLimiters,
  feature: AiFeature,
  familyId: string,
  childProfileId: string | null,
): Promise<boolean> {
  const delta = aiFeatureSpecs[feature].rateLimitCost;
  const keys = rateLimitKeys(familyId, childProfileId);
  try {
    if (keys.child !== null) {
      const child = await limiters.perChild.limit({ key: keys.child, delta });
      if (!child.success) return false;
    }
    const family = await limiters.perFamily.limit({ key: keys.family, delta });
    return family.success;
  } catch {
    return false;
  }
}
