import { describe, expect, it } from "vitest";
import { readAiGatewayConfig } from "../src/config";
import { aiFeatures, aiFeatureSpecs, aiLevelAllows } from "../src/features";
import { aiProviderIds, isProviderEnabled, termsCleared, vendorTerms } from "../src/providers";
import { aiRateLimitSettings } from "../src/rateLimits";

const env = {
  APP_ENV: "dev",
  AI_GATEWAY_ID: "storybook-studio-dev",
  AI_GATEWAY_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  AI_GATEWAY_TOKEN: "test-gateway-token-not-real-000",
  AI_ENABLED_PROVIDERS: "",
};

describe("readAiGatewayConfig", () => {
  it("reads a complete environment, with an empty allowlist by default", () => {
    const config = readAiGatewayConfig(env);
    expect(config?.gatewayId).toBe("storybook-studio-dev");
    expect(config?.enabledProviders.size).toBe(0);
    expect(readAiGatewayConfig({ ...env, AI_ENABLED_PROVIDERS: undefined })?.enabledProviders.size).toBe(0);
  });

  it("parses the allowlist", () => {
    expect([...(readAiGatewayConfig({ ...env, AI_ENABLED_PROVIDERS: " anthropic, ,openai " })?.enabledProviders ?? [])]).toEqual(["anthropic", "openai"]);
  });

  it.each([
    ["local has no gateway", { ...env, APP_ENV: "local" }],
    ["missing token", { ...env, AI_GATEWAY_TOKEN: undefined }],
    ["missing account", { ...env, AI_GATEWAY_ACCOUNT_ID: undefined }],
    ["malformed account", { ...env, AI_GATEWAY_ACCOUNT_ID: "not-an-account" }],
    ["another environment's gateway", { ...env, AI_GATEWAY_ID: "storybook-studio-production" }],
    ["missing gateway", { ...env, AI_GATEWAY_ID: undefined }],
  ])("returns null when %s", (_name, value) => {
    expect(readAiGatewayConfig(value)).toBeNull();
  });
});

describe("the provider allowlist", () => {
  it("has no vendor with signed terms yet (SS-116)", () => {
    for (const id of aiProviderIds) expect(termsCleared(vendorTerms[id])).toBe(false);
  });

  it("enables nothing, even when an environment lists every provider", () => {
    const everything = new Set<string>(aiProviderIds);
    for (const id of aiProviderIds) expect(isProviderEnabled(id, everything)).toBe(false);
  });

  it("needs every term, not just a date", () => {
    const partial = { ...vendorTerms.anthropic, noTraining: true, signedOn: "2026-12-01" };
    expect(termsCleared(partial)).toBe(false);
    expect(termsCleared({ ...partial, minimalRetention: true, minorsPermitted: true })).toBe(true);
  });

  it("never enables an unknown provider", () => {
    expect(isProviderEnabled("workers-ai", new Set(["workers-ai"]))).toBe(false);
  });
});

describe("AI levels and features", () => {
  it("Off allows nothing", () => {
    for (const f of aiFeatures) expect(aiLevelAllows("off", f)).toBe(false);
  });

  it("Light allows coaching, word help and read-aloud, not Magic Polish", () => {
    expect(aiFeatures.filter((f) => aiLevelAllows("light", f))).toEqual(["story_coach", "word_helper", "read_aloud"]);
  });

  it("Full allows everything", () => {
    for (const f of aiFeatures) expect(aiLevelAllows("full", f)).toBe(true);
  });

  it("every feature costs at least one rate-limit unit and fits in the child limit", () => {
    for (const f of aiFeatures) {
      expect(aiFeatureSpecs[f].rateLimitCost).toBeGreaterThanOrEqual(1);
      expect(aiFeatureSpecs[f].rateLimitCost).toBeLessThanOrEqual(aiRateLimitSettings.perChild.limit);
    }
    expect(aiRateLimitSettings.perChild.limit).toBeLessThanOrEqual(aiRateLimitSettings.perFamily.limit);
  });
});
