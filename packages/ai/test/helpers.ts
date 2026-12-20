import type { AiClientDeps, AiRunRequest } from "../src/client";
import { openAiMagicPolish } from "../src/magicPolish";
import type { AiGatewayConfig } from "../src/config";
import type { AiAccessCheck, AiFlagRecorder, AiModerationFlagEntry, AiModerator, AiRateLimiter, AiUseEntry, AiUseRecorder } from "../src/hooks";
import { vendorTerms, type AiProviderId, type VendorTerms } from "../src/providers";

// Synthetic data only (CLAUDE.md). The IDs, words and token are made up.

export const syntheticConfig: AiGatewayConfig = {
  appEnv: "staging",
  accountId: "0123456789abcdef0123456789abcdef",
  gatewayId: "storybook-studio-staging",
  token: "test-gateway-token-not-real-000",
  enabledProviders: new Set(["anthropic"]),
  demoProviders: new Set<string>(),
};

/** A registry where only Anthropic's terms are (pretend) signed, for tests. */
export const signedAnthropicRegistry: Readonly<Record<AiProviderId, VendorTerms>> = {
  ...vendorTerms,
  anthropic: { ...vendorTerms.anthropic, noTraining: true, minimalRetention: true, minorsPermitted: true, signedOn: "2026-12-01" },
};

export const syntheticChildWords = "The purple dragon was scared of the dark cave.";

export function storyCoachRequest(overrides: Partial<AiRunRequest> = {}): AiRunRequest {
  return {
    context: { feature: "story_coach", familyId: "fam_test_1", childProfileId: "kid_test_1", bookId: "book_test_1", pageId: "page_test_1" },
    childInput: { kind: "text", text: syntheticChildWords },
    provider: "anthropic",
    model: "claude-test-model",
    path: "v1/messages",
    body: { messages: [{ role: "user", content: syntheticChildWords }] },
    readOutput: async (response) => ({ kind: "text", text: ((await response.json()) as { text: string }).text }),
    ...overrides,
  };
}

export const allowLight: AiAccessCheck = { authorize: async () => ({ allowed: true, aiLevel: "light" }) };
export const allowFull: AiAccessCheck = { authorize: async () => ({ allowed: true, aiLevel: "full" }) };
export const allowAll: AiModerator = { moderate: async () => ({ decision: "allow" }) };
export const unlimited: AiRateLimiter = { consume: async () => true };

export function memoryRecorder(): AiUseRecorder & { entries: AiUseEntry[] } {
  const entries: AiUseEntry[] = [];
  return { entries, record: async (entry) => void entries.push(entry) };
}

export function memoryFlagRecorder(): AiFlagRecorder & { entries: AiModerationFlagEntry[] } {
  const entries: AiModerationFlagEntry[] = [];
  return { entries, record: async (entry) => void entries.push(entry) };
}

export interface FetchCall {
  url: string;
  init: RequestInit;
}

export function recordingFetch(response: () => Response = () => Response.json({ text: "What is the dragon afraid of?" })) {
  const calls: FetchCall[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return response();
  }) as typeof fetch;
  return { calls, fetch: fn };
}

export interface LogRecord {
  level: string;
  event: string;
  fields: Readonly<Record<string, unknown>>;
}

export function recordingLogger() {
  const lines: LogRecord[] = [];
  return { lines, logger: { log: (level: string, event: string, fields: Readonly<Record<string, unknown>> = {}) => void lines.push({ level, event, fields }) } };
}

export function baseDeps(overrides: Partial<AiClientDeps> = {}): AiClientDeps {
  return {
    config: syntheticConfig,
    accessCheck: allowLight,
    rateLimiter: unlimited,
    moderator: allowAll,
    flagRecorder: memoryFlagRecorder(),
    useRecorder: memoryRecorder(),
    registry: signedAnthropicRegistry,
    now: () => new Date("2026-12-14T12:00:00Z"),
    logger: recordingLogger().logger,
    ...overrides,
  };
}

/** A synthetic PNG: the signature bytes and a few made-up ones. */
export const syntheticPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5, 5, 5]);

/** A registry and config where OpenAI is (pretend) signed and allowlisted, for tests of the generic image path. */
export const magicPolishTestDeps: Pick<AiClientDeps, "config" | "registry"> = {
  config: { ...syntheticConfig, enabledProviders: new Set(["anthropic", "openai"]) },
  registry: { ...signedAnthropicRegistry, openai: { ...vendorTerms.openai, noTraining: true, minimalRetention: true, minorsPermitted: true, signedOn: "2026-12-01" } },
};

/** A valid Magic Polish request (SS-83): the child's drawing and the OpenAI adapter's fixed form. */
export function magicPolishTestRequest(overrides: Partial<AiRunRequest> = {}): AiRunRequest {
  return {
    context: { feature: "magic_polish", familyId: "fam_test_1", childProfileId: "kid_test_1", bookId: "book_test_1", pageId: "page_test_1" },
    childInput: { kind: "drawing", assetId: "asset_test_1" },
    provider: "openai",
    model: openAiMagicPolish.model,
    path: openAiMagicPolish.path,
    body: {},
    form: openAiMagicPolish.buildForm({ assetId: "asset_test_1", bytes: syntheticPng, contentType: "image/png" }, "close"),
    readOutput: async () => ({ kind: "image", bytes: syntheticPng, contentType: "image/png" }),
    ...overrides,
  };
}
