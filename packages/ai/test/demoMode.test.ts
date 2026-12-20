import { describe, expect, it } from "vitest";
import { createAiClient } from "../src/client";
import { readAiGatewayConfig, type AiGatewayConfig } from "../src/config";
import { AiRefusedError } from "../src/errors";
import { createGatewayImageClassifier } from "../src/moderation/image/classifier";
import { aiProviderIds, isDemoProvider, isDemoProviderAllowed, isProviderAllowed, isProviderEnabled, vendorTerms } from "../src/providers";
import { aiDemoMode, aiHelperOpen, imageModerationDemoMode } from "../src/wiring";
import { baseDeps, recordingFetch, recordingLogger, signedAnthropicRegistry, storyCoachRequest, syntheticConfig } from "./helpers";

// SS-199, owner decision 2026-12-20: demo mode lets dev and staging call AI
// vendors whose terms aren't signed yet, with synthetic data only, when they
// are on AI_DEMO_PROVIDERS. Production never does. Synthetic data only: the
// token, account and words are made up.

const accountId = "0".repeat(32);
const token = "synthetic-token-0123456789";

function envFor(appEnv: string, vars: Readonly<Record<string, string>> = {}) {
  return { APP_ENV: appEnv, AI_GATEWAY_ID: `storybook-studio-${appEnv}`, AI_GATEWAY_ACCOUNT_ID: accountId, AI_GATEWAY_TOKEN: token, ...vars };
}

function gates(appEnv: AiGatewayConfig["appEnv"], demo: readonly string[], enabled: readonly string[] = []): AiGatewayConfig {
  return { ...syntheticConfig, appEnv, gatewayId: `storybook-studio-${appEnv}`, enabledProviders: new Set(enabled), demoProviders: new Set(demo) };
}

const demoList = "openai,anthropic,azure-content-safety";

describe("readAiGatewayConfig: the demo list (SS-199)", () => {
  it("reads AI_DEMO_PROVIDERS in dev and staging", () => {
    for (const appEnv of ["dev", "staging"]) {
      const config = readAiGatewayConfig(envFor(appEnv, { AI_DEMO_PROVIDERS: " openai, ,anthropic " }));
      expect([...(config?.demoProviders ?? [])]).toEqual(["openai", "anthropic"]);
    }
  });

  it("ignores AI_DEMO_PROVIDERS in production, whatever it says", () => {
    const config = readAiGatewayConfig(envFor("production", { AI_DEMO_PROVIDERS: demoList }));
    expect(config).not.toBeNull();
    expect(config?.demoProviders.size).toBe(0);
  });

  it("is empty when the variable is unset or blank", () => {
    expect(readAiGatewayConfig(envFor("staging"))?.demoProviders.size).toBe(0);
    expect(readAiGatewayConfig(envFor("staging", { AI_DEMO_PROVIDERS: "" }))?.demoProviders.size).toBe(0);
  });

  it("gives no config at all locally, so local never calls a vendor", () => {
    expect(readAiGatewayConfig(envFor("local", { AI_DEMO_PROVIDERS: demoList }))).toBeNull();
  });
});

describe("isProviderAllowed: unsigned providers", () => {
  it("are refused in production even when the demo list names them", () => {
    // Built by hand, past config.ts, so the provider check alone is tested.
    const prod = gates("production", [...aiProviderIds], [...aiProviderIds]);
    for (const id of aiProviderIds) {
      expect(isProviderAllowed(id, prod)).toBe(false);
      expect(isDemoProviderAllowed(id, prod)).toBe(false);
      expect(isDemoProvider(id, prod)).toBe(false);
    }
  });

  it("are refused in production through the real config path", () => {
    const config = readAiGatewayConfig(envFor("production", { AI_DEMO_PROVIDERS: demoList, AI_ENABLED_PROVIDERS: demoList }));
    if (config === null) throw new Error("expected a config");
    for (const id of aiProviderIds) expect(isProviderAllowed(id, config)).toBe(false);
  });

  it("are refused in any environment that isn't dev or staging", () => {
    for (const appEnv of ["local", "prod", "Production", "staging ", ""]) {
      expect(isProviderAllowed("openai", { appEnv, enabledProviders: new Set(), demoProviders: new Set(["openai"]) })).toBe(false);
    }
  });

  it("are allowed in dev and staging only when on the demo list", () => {
    for (const appEnv of ["dev", "staging"] as const) {
      expect(isProviderAllowed("openai", gates(appEnv, ["openai"]))).toBe(true);
      expect(isProviderAllowed("azure-content-safety", gates(appEnv, ["azure-content-safety"]))).toBe(true);
      expect(isProviderAllowed("openai", gates(appEnv, []))).toBe(false);
      expect(isProviderAllowed("openai", gates(appEnv, ["anthropic"]))).toBe(false);
      // The signed allowlist doesn't enable an unsigned provider, in demo or not.
      expect(isProviderAllowed("openai", gates(appEnv, [], ["openai"]))).toBe(false);
    }
  });

  it("never lets an unknown provider through the demo list", () => {
    expect(isProviderAllowed("workers-ai", gates("staging", ["workers-ai"]))).toBe(false);
    expect(isProviderAllowed("madeup", gates("dev", ["madeup"]))).toBe(false);
  });
});

describe("isProviderAllowed: signed providers are unchanged", () => {
  it("need AI_ENABLED_PROVIDERS in every environment, production included", () => {
    for (const appEnv of ["dev", "staging", "production"] as const) {
      expect(isProviderAllowed("anthropic", gates(appEnv, [], ["anthropic"]), signedAnthropicRegistry)).toBe(true);
      expect(isProviderAllowed("anthropic", gates(appEnv, [], []), signedAnthropicRegistry)).toBe(false);
      expect(isProviderAllowed("anthropic", gates(appEnv, [], ["anthropic"]), signedAnthropicRegistry)).toBe(
        isProviderEnabled("anthropic", new Set(["anthropic"]), signedAnthropicRegistry),
      );
    }
  });

  it("are not enabled by the demo list alone", () => {
    expect(isProviderAllowed("anthropic", gates("staging", ["anthropic"]), signedAnthropicRegistry)).toBe(false);
    expect(isDemoProvider("anthropic", gates("staging", ["anthropic"], ["anthropic"]), signedAnthropicRegistry)).toBe(false);
  });

  it("the committed registry still records every vendor as unsigned", () => {
    for (const id of aiProviderIds) expect(vendorTerms[id].signedOn).toBeNull();
  });
});

describe("createAiClient in demo mode", () => {
  const unsigned = vendorTerms; // the committed registry: Anthropic unsigned

  it("calls an unsigned provider on staging's demo list, through the gateway, and logs it as demo", async () => {
    const net = recordingFetch();
    const log = recordingLogger();
    const client = createAiClient(baseDeps({ config: gates("staging", ["anthropic"]), registry: unsigned, fetch: net.fetch, logger: log.logger }));
    const out = await client.run(storyCoachRequest());
    expect(out.outcome).toBe("released");
    expect(net.calls).toHaveLength(1);
    expect(net.calls[0]?.url.startsWith("https://gateway.ai.cloudflare.com/v1/")).toBe(true);
    expect(log.lines.find((l) => l.event === "ai.call.completed")?.fields.demo).toBe(true);
  });

  it("refuses the same call in production, before anything leaves the Worker", async () => {
    const net = recordingFetch();
    const client = createAiClient(
      baseDeps({ config: gates("production", ["anthropic"], ["anthropic"]), registry: unsigned, fetch: net.fetch }),
    );
    const error = await client.run(storyCoachRequest()).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(AiRefusedError);
    expect((error as AiRefusedError).reason).toBe("provider_not_enabled");
    expect(net.calls).toHaveLength(0);
  });

  it("keeps the AI level check on: a denied access check still refuses", async () => {
    const net = recordingFetch();
    const client = createAiClient(
      baseDeps({
        config: gates("staging", ["anthropic"]),
        registry: unsigned,
        fetch: net.fetch,
        accessCheck: { authorize: async () => ({ allowed: false }) },
      }),
    );
    await expect(client.run(storyCoachRequest())).rejects.toBeInstanceOf(AiRefusedError);
    expect(net.calls).toHaveLength(0);
  });

  it("logs a signed provider's call as not demo", async () => {
    const log = recordingLogger();
    await createAiClient(baseDeps({ fetch: recordingFetch().fetch, logger: log.logger })).run(storyCoachRequest());
    expect(log.lines.find((l) => l.event === "ai.call.completed")?.fields.demo).toBe(false);
  });
});

describe("the moderation vendor in demo mode", () => {
  it("builds the Azure image classifier on staging's demo list", () => {
    const config = readAiGatewayConfig(envFor("staging", { AI_DEMO_PROVIDERS: "azure-content-safety" }));
    expect(createGatewayImageClassifier({ config })).not.toBeNull();
  });

  it("never builds it in production", () => {
    const config = readAiGatewayConfig(envFor("production", { AI_DEMO_PROVIDERS: "azure-content-safety", AI_ENABLED_PROVIDERS: "azure-content-safety" }));
    expect(createGatewayImageClassifier({ config })).toBeNull();
  });
});

describe("aiDemoMode: the notice switch", () => {
  it("is on in dev or staging with an unsigned provider on the demo list", () => {
    expect(aiDemoMode(envFor("staging", { AI_DEMO_PROVIDERS: demoList }))).toBe(true);
    expect(aiDemoMode(envFor("dev", { AI_DEMO_PROVIDERS: "openai" }))).toBe(true);
  });

  it("is off with an empty list, in production, locally and without gateway secrets", () => {
    expect(aiDemoMode(envFor("staging"))).toBe(false);
    expect(aiDemoMode(envFor("dev", { AI_DEMO_PROVIDERS: "" }))).toBe(false);
    expect(aiDemoMode(envFor("production", { AI_DEMO_PROVIDERS: demoList }))).toBe(false);
    expect(aiDemoMode(envFor("local", { AI_DEMO_PROVIDERS: demoList }))).toBe(false);
    expect(aiDemoMode({ APP_ENV: "staging", AI_GATEWAY_ID: "storybook-studio-staging", AI_DEMO_PROVIDERS: demoList })).toBe(false);
  });

  it("is off for a list holding only unknown or signed providers", () => {
    expect(aiDemoMode(envFor("staging", { AI_DEMO_PROVIDERS: "madeup" }))).toBe(false);
    expect(aiDemoMode(envFor("staging", { AI_DEMO_PROVIDERS: "anthropic" }), signedAnthropicRegistry)).toBe(false);
  });
});

describe("aiHelperOpen in demo mode", () => {
  const flags = { isEnabled: async () => true };

  it("opens a helper whose unsigned vendor is on staging's demo list", async () => {
    const env = envFor("staging", { AI_DEMO_PROVIDERS: "anthropic" });
    expect(await aiHelperOpen({ env, flags, feature: "word_helper", provider: "anthropic", familyId: "fam_test_1" })).toBe(true);
  });

  it("keeps it closed in production", async () => {
    const env = envFor("production", { AI_DEMO_PROVIDERS: "anthropic", AI_ENABLED_PROVIDERS: "anthropic" });
    expect(await aiHelperOpen({ env, flags, feature: "word_helper", provider: "anthropic", familyId: "fam_test_1" })).toBe(false);
  });
});

describe("imageModerationDemoMode (SS-199): pictures to an unsigned moderation vendor", () => {
  it("is on in dev or staging with azure-content-safety on the demo list", () => {
    expect(imageModerationDemoMode(envFor("staging", { AI_DEMO_PROVIDERS: demoList }))).toBe(true);
    expect(imageModerationDemoMode(envFor("dev", { AI_DEMO_PROVIDERS: "azure-content-safety" }))).toBe(true);
  });

  it("is off without it on the list, in production, locally, or once the vendor is signed", () => {
    expect(imageModerationDemoMode(envFor("staging", { AI_DEMO_PROVIDERS: "openai,anthropic" }))).toBe(false);
    expect(imageModerationDemoMode(envFor("production", { AI_DEMO_PROVIDERS: demoList }))).toBe(false);
    expect(imageModerationDemoMode(envFor("local", { AI_DEMO_PROVIDERS: demoList }))).toBe(false);
    const signedAzure = {
      ...vendorTerms,
      "azure-content-safety": { ...vendorTerms["azure-content-safety"], noTraining: true, minimalRetention: true, minorsPermitted: true, signedOn: "2026-12-01" },
    };
    expect(
      imageModerationDemoMode(envFor("staging", { AI_DEMO_PROVIDERS: "azure-content-safety", AI_ENABLED_PROVIDERS: "azure-content-safety" }), signedAzure),
    ).toBe(false);
  });
});
