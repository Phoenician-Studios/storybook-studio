// The AI vendor registry and the provider allowlist (SS-34).
//
// CLAUDE.md: only use vendors whose terms rule out training on our data and
// keep retention minimal. Legal Workplan §2.4 and §2.8: each vendor needs a
// DPA with no training, minimal retention and use with minors permitted.
// Signing those terms is a founder action (SS-116). Until a vendor's terms
// are signed, its entry here stays `termsSigned: false` and the client
// refuses it, whatever the environment's allowlist says.
//
// A provider is enabled only when BOTH hold:
//   1. its entry below records signed terms (a reviewed code change, citing
//      the signed agreement), and
//   2. the environment lists it in AI_ENABLED_PROVIDERS (wrangler vars, empty
//      by default in every environment).
//
// No provider API keys live in this repo or in the Workers: the gateways run
// in BYOK-only mode, so keys are stored in AI Gateway itself once terms are
// signed (docs/ai-gateway.md).

export const aiProviderIds = ["anthropic", "openai", "google-vertex-ai", "elevenlabs"] as const;
export type AiProviderId = (typeof aiProviderIds)[number];

export interface VendorTerms {
  /** The AI Gateway provider path segment (https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/<segment>/...). */
  readonly gatewaySegment: string;
  /**
   * Fixed headers the provider's API requires on every request (an API
   * version, never a key: keys live in the gateway, BYOK). They can't
   * override the gateway's own `cf-aig-*` headers.
   */
  readonly requestHeaders: Readonly<Record<string, string>>;
  /** What we would use it for. */
  readonly use: string;
  /** Signed terms rule out training on our inputs and outputs. */
  readonly noTraining: boolean;
  /** Signed terms keep retention zero or minimal, with a stated period. */
  readonly minimalRetention: boolean;
  /** Signed terms permit use in a product for children, with our safeguards. */
  readonly minorsPermitted: boolean;
  /** Date the DPA and terms were signed (YYYY-MM-DD), or null. */
  readonly signedOn: string | null;
}

export const vendorTerms: Readonly<Record<AiProviderId, VendorTerms>> = {
  anthropic: {
    gatewaySegment: "anthropic",
    // Required by the Messages API; BYOK adds the key, not this.
    requestHeaders: { "anthropic-version": "2023-06-01" },
    use: "Story Coach and word helper (Claude)",
    noTraining: false,
    minimalRetention: false,
    minorsPermitted: false,
    signedOn: null,
  },
  openai: {
    gatewaySegment: "openai",
    requestHeaders: {},
    use: "Magic Polish image model (candidate, zero retention needed)",
    noTraining: false,
    minimalRetention: false,
    minorsPermitted: false,
    signedOn: null,
  },
  "google-vertex-ai": {
    gatewaySegment: "google-vertex-ai",
    requestHeaders: {},
    use: "Magic Polish image model (candidate)",
    noTraining: false,
    minimalRetention: false,
    minorsPermitted: false,
    signedOn: null,
  },
  elevenlabs: {
    gatewaySegment: "elevenlabs",
    requestHeaders: {},
    use: "Read-aloud text to speech (zero retention is Enterprise only)",
    noTraining: false,
    minimalRetention: false,
    minorsPermitted: false,
    signedOn: null,
  },
};

/** True when the vendor's signed terms meet every requirement. */
export function termsCleared(terms: VendorTerms): boolean {
  return terms.noTraining && terms.minimalRetention && terms.minorsPermitted && terms.signedOn !== null;
}

export function isAiProviderId(value: string): value is AiProviderId {
  return (aiProviderIds as readonly string[]).includes(value);
}

/**
 * Whether the client may call `provider` in an environment whose allowlist is
 * `allowlist`. Both gates must pass; an unknown provider never does.
 */
export function isProviderEnabled(
  provider: string,
  allowlist: ReadonlySet<string>,
  registry: Readonly<Record<AiProviderId, VendorTerms>> = vendorTerms,
): boolean {
  if (!isAiProviderId(provider)) return false;
  if (!allowlist.has(provider)) return false;
  return termsCleared(registry[provider]);
}
