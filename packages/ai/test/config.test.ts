import { describe, expect, it } from "vitest";
import { readAiGatewayConfig } from "../src/config";
import { aiFeatures, aiFeatureSpecs, aiLevelAllows } from "../src/features";
import { aiProviderIds, isProviderEnabled, termsCleared, vendorTerms } from "../src/providers";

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

  it("Light allows coaching, word help, read-aloud and parent writing help, not Magic Polish", () => {
    expect(aiFeatures.filter((f) => aiLevelAllows("light", f))).toEqual(["story_coach", "word_helper", "read_aloud", "parent_writing_help"]);
  });

  it("page ideas (SS-234) are text help at Full, costing 5 units", () => {
    expect(aiFeatureSpecs.page_draft).toEqual({ minimumLevel: "full", outputKind: "text", rateLimitCost: 2 });
    expect(aiFeatureSpecs.story_draft).toEqual({ minimumLevel: "full", outputKind: "text", rateLimitCost: 5 });
    expect(aiFeatureSpecs.page_ideas).toEqual({ minimumLevel: "full", outputKind: "text", rateLimitCost: 5 });
    expect(aiFeatureSpecs.storylines).toEqual({ minimumLevel: "full", outputKind: "text", rateLimitCost: 5 });
  });

  it("parent writing help (SS-80) is text help at Light, costing 2 units", () => {
    expect(aiFeatureSpecs.parent_writing_help).toEqual({ minimumLevel: "light", outputKind: "text", rateLimitCost: 2 });
  });

  it("Full allows everything", () => {
    for (const f of aiFeatures) expect(aiLevelAllows("full", f)).toBe(true);
  });

  it("every feature costs a whole number of rate-limit units, at most 5", () => {
    // packages/db's consumeAiQuota accepts 1 to 20 units (the child limit).
    for (const f of aiFeatures) {
      expect(Number.isInteger(aiFeatureSpecs[f].rateLimitCost)).toBe(true);
      expect(aiFeatureSpecs[f].rateLimitCost).toBeGreaterThanOrEqual(1);
      expect(aiFeatureSpecs[f].rateLimitCost).toBeLessThanOrEqual(5);
    }
  });
});

describe("provider request headers", () => {
  it("never carry a credential, and never touch the gateway's own headers", () => {
    for (const id of aiProviderIds) {
      for (const name of Object.keys(vendorTerms[id].requestHeaders)) {
        expect(name.toLowerCase(), id).not.toMatch(/^cf-aig-|^authorization$|key|token/);
      }
    }
  });

  it("can't override the gateway headers even if a registry entry tried", async () => {
    const { buildGatewayRequest } = await import("../src/gateway");
    const { vendorTerms: terms } = await import("../src/providers");
    const original = terms.anthropic.requestHeaders;
    (terms.anthropic as { requestHeaders: Record<string, string> }).requestHeaders = { "cf-aig-collect-log-payload": "true", "x-api-key": "nope", "anthropic-version": "2023-06-01" };
    try {
      const req = buildGatewayRequest(
        { appEnv: "dev", accountId: "0123456789abcdef0123456789abcdef", gatewayId: "storybook-studio-dev", token: "test-gateway-token-not-real-000", enabledProviders: new Set(), demoProviders: new Set() },
        "anthropic",
        "v1/messages",
        "story_coach",
      );
      expect(req.headers["cf-aig-collect-log-payload"]).toBe("false");
      expect(req.headers["x-api-key"]).toBeUndefined();
      expect(req.headers["anthropic-version"]).toBe("2023-06-01");
    } finally {
      (terms.anthropic as { requestHeaders: Readonly<Record<string, string>> }).requestHeaders = original;
    }
  });
});
