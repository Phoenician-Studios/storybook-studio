import { isDemoEnvironment } from "./config";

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
// Demo mode (SS-199, owner decision 2026-12-20). A provider whose terms are
// NOT signed may still be called when ALL of these hold:
//   1. the environment is dev or staging (`demoEnvironments`), never
//      production or local (local has no gateway at all), and
//   2. the environment lists it in AI_DEMO_PROVIDERS (a separate variable,
//      read only in dev and staging: config.ts).
// It is for a live demo run by the team with synthetic drawings and test
// accounts only, so no real child data reaches an unsigned vendor. Every
// other safeguard stays on: AI Gateway, consent and the per-child AI level,
// flags, rate limits, moderation of the output, labels and the AI-use log.
// A signed provider is unaffected: it still needs AI_ENABLED_PROVIDERS, and
// the demo list doesn't enable it. In production an unsigned provider is
// always refused, whatever the variables say.
//
// No provider API keys live in this repo or in the Workers: the gateways run
// in BYOK-only mode, so keys are stored in AI Gateway itself once terms are
// signed (docs/ai-gateway.md).

export const aiProviderIds = ["anthropic", "openai", "google-vertex-ai", "elevenlabs", "azure-content-safety", "azure-speech", "azure-speech-tts"] as const;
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
  // SS-107: image moderation of uploads, drawings and AI images. The user's
  // vendor choice (2026-12-17, Jira SS-107). Microsoft's Content Safety
  // privacy page says inputs aren't stored, used for training or seen by
  // staff, and stay in the resource's region; that is NOT a signed agreement.
  // Still open, so it stays unsigned and off: the Content Safety resource in a
  // US region with Microsoft's data agreement confirmed to cover it, the terms
  // confirmed to allow use with children, and this entry recorded as signed.
  // Reached through an AI Gateway custom provider (`custom-<slug>`), whose
  // base URL (the Azure resource endpoint) and key (BYOK) live in the gateway,
  // never in this repo or a Worker. Not set up in any environment yet.
  "azure-content-safety": {
    gatewaySegment: "custom-azure-content-safety",
    requestHeaders: {},
    use: "Image moderation of uploads, drawings and AI images (Azure AI Content Safety)",
    noTraining: false,
    minimalRetention: false,
    minorsPermitted: false,
    signedOn: null,
  },
  // SS-72: voice typing, Azure AI Speech's real-time speech-to-text only
  // (the user's choice, 2026-12-18, Jira SS-72; one Microsoft agreement with
  // Content Safety). Microsoft's documentation says real-time recognition
  // keeps no audio or text; batch transcription stores both, so the adapter
  // only ever calls the real-time path (speech/azure.ts) and refuses any
  // other. That is NOT a signed agreement. Still open, so it stays unsigned
  // and off: the Speech resource in a US region with Microsoft's data
  // agreement confirmed to cover it, the terms confirmed to allow use with
  // children (Legal Workplan §2.4, §2.8), and this entry recorded as signed.
  // Reached through an AI Gateway custom provider; its base URL (the
  // resource's speech-to-text endpoint) and key (BYOK) live in the gateway.
  "azure-speech": {
    gatewaySegment: "custom-azure-speech",
    requestHeaders: {},
    use: "Voice typing: real-time speech-to-text of a child's dictation (Azure AI Speech), never batch transcription",
    noTraining: false,
    minimalRetention: false,
    minorsPermitted: false,
    signedOn: null,
  },
  // SS-78: read-back ("Hear my page"), Azure AI Speech's real-time
  // text-to-speech only (the user's choice, 2026-12-18, Jira SS-78): the same
  // Microsoft resource and agreement as voice typing above. It has its own
  // entry because it is a different use (the page's words go out and audio
  // comes back) reached at a different address: the resource's text-to-speech
  // endpoint is a second AI Gateway custom provider, with the base URL and
  // the key (BYOK) in the gateway. So each use is recorded and switched on
  // by itself. Only the real-time synthesis path with a stock neural voice
  // is ever called (readAloud/azure.ts): never batch synthesis, long audio or
  // a custom voice, which keep text or audio at the vendor. Still open, so
  // it stays unsigned and off: the Speech resource in a US region with
  // Microsoft's data agreement confirmed to cover it, the terms confirmed to
  // rule out training on and keeping the text and to allow use with children
  // (Legal Workplan §2.4, §2.8), and this entry recorded as signed.
  "azure-speech-tts": {
    gatewaySegment: "custom-azure-speech-tts",
    // What the synthesis API needs besides the body: the audio format and a
    // client name. Never a key.
    requestHeaders: { "x-microsoft-outputformat": "audio-24khz-48kbitrate-mono-mp3", "user-agent": "storybook-studio" },
    use: "Read-back: real-time text-to-speech of a page's own words (Azure AI Speech), never batch synthesis or a custom voice",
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

/**
 * What an environment allows, from `readAiGatewayConfig`: its name, its
 * allowlist of signed providers and its demo list (empty outside dev and
 * staging).
 */
export interface ProviderGates {
  readonly appEnv: string;
  readonly enabledProviders: ReadonlySet<string>;
  readonly demoProviders: ReadonlySet<string>;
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

/**
 * Demo mode (SS-199): whether an unsigned `provider` may be called here.
 * Only in dev or staging, only when listed in the demo list, and only for a
 * provider whose terms are not signed (a signed one goes through
 * `isProviderEnabled`). Production: always false.
 */
export function isDemoProviderAllowed(
  provider: string,
  gates: ProviderGates,
  registry: Readonly<Record<AiProviderId, VendorTerms>> = vendorTerms,
): boolean {
  if (!isAiProviderId(provider)) return false;
  if (!isDemoEnvironment(gates.appEnv)) return false;
  if (termsCleared(registry[provider])) return false;
  return gates.demoProviders.has(provider);
}

/**
 * The one check every caller uses before a gateway call: a signed provider
 * on the environment's allowlist (unchanged), or an unsigned one in dev or
 * staging demo mode. An unknown provider never passes.
 */
export function isProviderAllowed(
  provider: string,
  gates: ProviderGates,
  registry: Readonly<Record<AiProviderId, VendorTerms>> = vendorTerms,
): boolean {
  return isProviderEnabled(provider, gates.enabledProviders, registry) || isDemoProviderAllowed(provider, gates, registry);
}

/**
 * Whether `provider` would only be reached through demo mode here, for the
 * "Demo: synthetic data only" notice and the logs. False in production.
 */
export function isDemoProvider(
  provider: string,
  gates: ProviderGates,
  registry: Readonly<Record<AiProviderId, VendorTerms>> = vendorTerms,
): boolean {
  return !isProviderEnabled(provider, gates.enabledProviders, registry) && isDemoProviderAllowed(provider, gates, registry);
}
