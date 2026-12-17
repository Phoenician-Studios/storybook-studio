import { createFamilyKeyer, createFlagEvaluator, createInMemoryFlagProvider, type FlagEvaluator } from "@storybook-studio/flags";
import { textModerationCategories } from "@storybook-studio/text-scan";
import { describe, expect, it } from "vitest";
import {
  aiFeatureFlags,
  aiKillSwitchFlag,
  buildAzureImageBody,
  buildGatewayRequest,
  createGatewayImageClassifier,
  createImageModerator,
  createOutputModerator,
  createServerAiClient,
  createTextModerator,
  imageModerationCategories,
  imageModerationFlag,
  isProviderEnabled,
  readAzureImageVerdict,
  serverImageModerator,
  unavailableImageModerator,
  vendorTerms,
  type AiDataAccess,
  type AiProviderId,
  type ImageClassifier,
  type ImageModerator,
  type VendorTerms,
} from "../src";
import { recordingFetch, recordingLogger, syntheticConfig } from "./helpers";

// Image moderation (SS-107), with test doubles only: no Azure, no gateway, no
// real flag provider. The "images" are a few synthetic bytes with the right
// file signature, never a real picture.

const quiet = { log: () => {} };
const secret = "synthetic-test-secret-that-is-long-enough-0123456789";
const family = { familyId: "fam_test_1" };

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9]);
const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 7]);

/** A registry where only Azure AI Content Safety is (pretend) signed, for tests. */
const signedAzureRegistry: Readonly<Record<AiProviderId, VendorTerms>> = {
  ...vendorTerms,
  "azure-content-safety": { ...vendorTerms["azure-content-safety"], noTraining: true, minimalRetention: true, minorsPermitted: true, signedOn: "2026-12-01" },
};
const azureConfig = { ...syntheticConfig, enabledProviders: new Set(["azure-content-safety"]) };

async function flagsWith(on: readonly string[]): Promise<FlagEvaluator> {
  const rules = Object.fromEntries(on.map((f) => [f, true]));
  return createFlagEvaluator({ provider: createInMemoryFlagProvider(rules), familyKeyer: await createFamilyKeyer(secret), environment: "staging", logger: quiet });
}

function fixedClassifier(verdict: Awaited<ReturnType<ImageClassifier["classify"]>> | Error): ImageClassifier & { calls: number } {
  const c = {
    calls: 0,
    classify: async () => {
      c.calls += 1;
      if (verdict instanceof Error) throw verdict;
      return verdict;
    },
  };
  return c;
}

function azureAnswer(levels: Partial<Record<"Hate" | "SelfHarm" | "Sexual" | "Violence", number>>): Response {
  const all = { Hate: 0, SelfHarm: 0, Sexual: 0, Violence: 0, ...levels };
  return Response.json({ categoriesAnalysis: Object.entries(all).map(([category, severity]) => ({ category, severity })) });
}

describe("the vendor entry (SS-107: Azure AI Content Safety, not signed yet)", () => {
  it("is recorded unsigned and off: no terms, no date, refused whatever the allowlist says", () => {
    const azure = vendorTerms["azure-content-safety"];
    expect(azure).toMatchObject({ noTraining: false, minimalRetention: false, minorsPermitted: false, signedOn: null });
    expect(isProviderEnabled("azure-content-safety", new Set(["azure-content-safety"]))).toBe(false);
  });

  it("goes through an AI Gateway custom provider: no Azure host anywhere in the entry", () => {
    expect(vendorTerms["azure-content-safety"].gatewaySegment).toBe("custom-azure-content-safety");
    expect(JSON.stringify(vendorTerms["azure-content-safety"])).not.toMatch(/azure\.com|cognitiveservices/i);
  });

  it("can only find categories the flag table knows", () => {
    for (const c of imageModerationCategories) expect(textModerationCategories).toContain(c);
  });
});

describe("the Azure adapter", () => {
  it("sends the image as base64 with every category and nothing else", () => {
    expect(buildAzureImageBody(png)).toEqual({
      image: { content: btoa(String.fromCharCode(...png)) },
      categories: ["Hate", "SelfHarm", "Sexual", "Violence"],
      outputType: "FourSeverityLevels",
    });
  });

  it("reads all zeros as nothing found", async () => {
    await expect(readAzureImageVerdict(azureAnswer({}))).resolves.toEqual({ flagged: false });
  });

  it("flags anything above 0, at the strictest bar, and keeps the worst category", async () => {
    await expect(readAzureImageVerdict(azureAnswer({ Sexual: 2 }))).resolves.toEqual({ flagged: true, category: "sexual_content", severity: "low" });
    await expect(readAzureImageVerdict(azureAnswer({ Violence: 2, SelfHarm: 4 }))).resolves.toEqual({ flagged: true, category: "self_harm", severity: "medium" });
    await expect(readAzureImageVerdict(azureAnswer({ Hate: 6, Violence: 4 }))).resolves.toEqual({ flagged: true, category: "hate", severity: "high" });
  });

  it("names a child-safety category whenever one is found, so the second-reviewer rule applies (Codex, PR #87)", async () => {
    await expect(readAzureImageVerdict(azureAnswer({ Hate: 6, Sexual: 2 }))).resolves.toEqual({ flagged: true, category: "sexual_content", severity: "high" });
    await expect(readAzureImageVerdict(azureAnswer({ Violence: 6, SelfHarm: 2 }))).resolves.toEqual({ flagged: true, category: "self_harm", severity: "high" });
    await expect(readAzureImageVerdict(azureAnswer({ SelfHarm: 4, Sexual: 2 }))).resolves.toEqual({ flagged: true, category: "sexual_content", severity: "medium" });
    await expect(readAzureImageVerdict(azureAnswer({ Hate: 4, Violence: 4 }))).resolves.toMatchObject({ flagged: true, severity: "medium" });
  });

  it("throws on an answer it can't read or that misses a category (never a pass)", async () => {
    await expect(readAzureImageVerdict(Response.json({}))).rejects.toThrow();
    await expect(readAzureImageVerdict(Response.json({ categoriesAnalysis: [{ category: "Hate", severity: 0 }] }))).rejects.toThrow();
    await expect(readAzureImageVerdict(Response.json({ categoriesAnalysis: [{ category: "Hate", severity: "none" }] }))).rejects.toThrow();
  });
});

describe("createGatewayImageClassifier", () => {
  it("is null today: no gateway config, or Azure unsigned even when allowlisted", () => {
    expect(createGatewayImageClassifier({ config: null })).toBeNull();
    expect(createGatewayImageClassifier({ config: azureConfig })).toBeNull();
  });

  it("is null when signed but not on the environment's allowlist (both gates)", () => {
    expect(createGatewayImageClassifier({ config: syntheticConfig, registry: signedAzureRegistry })).toBeNull();
  });

  it("calls the gateway's custom provider with payload logging off, the cache skipped and only the purpose as metadata", async () => {
    const http = recordingFetch(() => azureAnswer({}));
    const classifier = createGatewayImageClassifier({ config: azureConfig, registry: signedAzureRegistry, fetch: http.fetch, logger: quiet });
    expect(classifier).not.toBeNull();
    await expect(classifier?.classify({ bytes: png, contentType: "image/png" })).resolves.toEqual({ flagged: false });
    expect(http.calls).toHaveLength(1);
    const call = http.calls[0]!;
    expect(call.url).toBe(
      "https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/storybook-studio-staging/custom-azure-content-safety/contentsafety/image:analyze?api-version=2024-09-01",
    );
    const headers = call.init.headers as Record<string, string>;
    expect(headers["cf-aig-collect-log-payload"]).toBe("false");
    expect(headers["cf-aig-skip-cache"]).toBe("true");
    expect(headers["cf-aig-metadata"]).toBe(JSON.stringify({ feature: "image_moderation" }));
    expect(String(call.init.body)).not.toContain("fam_test");
  });

  it("throws on a failed call or an unreadable answer, and logs no content", async () => {
    const log = recordingLogger();
    const failing = createGatewayImageClassifier({ config: azureConfig, registry: signedAzureRegistry, fetch: recordingFetch(() => new Response("no", { status: 500 })).fetch, logger: log.logger });
    await expect(failing?.classify({ bytes: png, contentType: "image/png" })).rejects.toMatchObject({ name: "ImageClassifierError", status: 500 });
    const garbled = createGatewayImageClassifier({ config: azureConfig, registry: signedAzureRegistry, fetch: recordingFetch(() => Response.json({ nope: 1 })).fetch, logger: log.logger });
    await expect(garbled?.classify({ bytes: png, contentType: "image/png" })).rejects.toMatchObject({ name: "ImageClassifierError" });
    expect(JSON.stringify(log.lines)).not.toContain(btoa(String.fromCharCode(...png)));
  });
});

describe("buildGatewayRequest query", () => {
  it("accepts plain API-version parameters and refuses anything else", () => {
    expect(buildGatewayRequest(syntheticConfig, "anthropic", "v1/messages", "story_coach", { "api-version": "2024-09-01" }).url).toMatch(/\?api-version=2024-09-01$/);
    expect(() => buildGatewayRequest(syntheticConfig, "anthropic", "v1/messages", "story_coach", { "api-version": "x&y=z" })).toThrow();
    expect(() => buildGatewayRequest(syntheticConfig, "anthropic", "v1/messages", "story_coach", { "a b": "1" })).toThrow();
  });
});

describe("createImageModerator (fails closed)", () => {
  it("is unavailable with no signed vendor: the default today", async () => {
    const moderator = createImageModerator({ classifier: null, flags: await flagsWith([imageModerationFlag]), logger: quiet });
    await expect(moderator.check({ bytes: png, contentType: "image/png" }, family)).resolves.toEqual({ outcome: "unavailable", reason: "not_configured" });
    await expect(unavailableImageModerator.check({ bytes: png, contentType: "image/png" }, family)).resolves.toEqual({ outcome: "unavailable", reason: "not_configured" });
  });

  it("is switched off while the flag is off, missing or failing, and sends nothing", async () => {
    const classifier = fixedClassifier({ flagged: false });
    const failingFlags: FlagEvaluator = { isEnabled: async () => Promise.reject(new Error("down")) };
    for (const flags of [null, await flagsWith([]), await flagsWith([aiKillSwitchFlag, ...Object.values(aiFeatureFlags)]), failingFlags]) {
      const moderator = createImageModerator({ classifier, flags, logger: quiet });
      await expect(moderator.check({ bytes: png, contentType: "image/png" }, family)).resolves.toEqual({ outcome: "unavailable", reason: "switched_off" });
    }
    expect(classifier.calls).toBe(0);
  });

  it("is on for a family only with a vendor wired and the flag on", async () => {
    expect(await createImageModerator({ classifier: null, flags: await flagsWith([imageModerationFlag]), logger: quiet }).enabledFor(family)).toBe(false);
    expect(await createImageModerator({ classifier: fixedClassifier({ flagged: false }), flags: await flagsWith([]), logger: quiet }).enabledFor(family)).toBe(false);
    expect(await createImageModerator({ classifier: fixedClassifier({ flagged: false }), flags: null, logger: quiet }).enabledFor(family)).toBe(false);
    const failingFlags: FlagEvaluator = { isEnabled: async () => Promise.reject(new Error("down")) };
    expect(await createImageModerator({ classifier: fixedClassifier({ flagged: false }), flags: failingFlags, logger: quiet }).enabledFor(family)).toBe(false);
    expect(await createImageModerator({ classifier: fixedClassifier({ flagged: false }), flags: await flagsWith([imageModerationFlag]), logger: quiet }).enabledFor(family)).toBe(true);
    expect(await unavailableImageModerator.enabledFor(family)).toBe(false);
  });

  it("passes only what the vendor checked and found nothing in", async () => {
    const flags = await flagsWith([imageModerationFlag]);
    const moderator = createImageModerator({ classifier: fixedClassifier({ flagged: false }), flags, logger: quiet });
    for (const [bytes, contentType] of [[png, "image/png"], [jpeg, "image/jpeg"], [webp, "image/webp; charset=binary"]] as const) {
      await expect(moderator.check({ bytes, contentType }, family)).resolves.toEqual({ outcome: "passed" });
    }
  });

  it("flags what the vendor found", async () => {
    const moderator = createImageModerator({ classifier: fixedClassifier({ flagged: true, category: "violence", severity: "medium" }), flags: await flagsWith([imageModerationFlag]), logger: quiet });
    await expect(moderator.check({ bytes: png, contentType: "image/png" }, family)).resolves.toEqual({ outcome: "flagged", category: "violence", severity: "medium" });
  });

  it("never passes an image it can't check: wrong type, bytes that don't match the type, too large, or a failed call", async () => {
    const flags = await flagsWith([imageModerationFlag]);
    const classifier = fixedClassifier({ flagged: false });
    const moderator = createImageModerator({ classifier, flags, logger: quiet });
    await expect(moderator.check({ bytes: png, contentType: "image/svg+xml" }, family)).resolves.toMatchObject({ reason: "unsupported_image" });
    await expect(moderator.check({ bytes: png, contentType: "image/jpeg" }, family)).resolves.toMatchObject({ reason: "unsupported_image" });
    await expect(moderator.check({ bytes: new Uint8Array(), contentType: "image/png" }, family)).resolves.toMatchObject({ reason: "unsupported_image" });
    const big = new Uint8Array(4 * 1024 * 1024 + 1);
    big.set(png);
    await expect(moderator.check({ bytes: big, contentType: "image/png" }, family)).resolves.toMatchObject({ reason: "image_too_large" });
    expect(classifier.calls).toBe(0);
    const failing = createImageModerator({ classifier: fixedClassifier(new Error("boom")), flags, logger: quiet });
    await expect(failing.check({ bytes: png, contentType: "image/png" }, family)).resolves.toEqual({ outcome: "unavailable", reason: "classifier_failed" });
  });

  it("logs codes only: never the image, the family or its size", async () => {
    const log = recordingLogger();
    const moderator = createImageModerator({ classifier: fixedClassifier({ flagged: true, category: "hate", severity: "high" }), flags: await flagsWith([imageModerationFlag]), logger: log.logger });
    await moderator.check({ bytes: png, contentType: "image/png" }, family);
    const text = JSON.stringify(log.lines);
    expect(text).not.toContain("fam_test_1");
    expect(text).not.toContain(btoa(String.fromCharCode(...png)));
    expect(log.lines.map((l) => l.event)).toEqual(["image_moderation.flagged"]);
  });
});

describe("AI image output (moderate all AI output)", () => {
  const context = { feature: "magic_polish" as const, familyId: "fam_test_1", childProfileId: "kid_test_1", bookId: "book_test_1", pageId: "page_test_1" };
  const text = createTextModerator();

  it("releases an AI image only when it passed", async () => {
    const passing: ImageModerator = { check: async () => ({ outcome: "passed" }), enabledFor: async () => true };
    await expect(createOutputModerator({ text, image: passing }).moderate({ kind: "image", bytes: png, contentType: "image/png" }, context)).resolves.toEqual({ decision: "allow" });
  });

  it("flags a flagged AI image (the client then records it for review and withholds it)", async () => {
    const flagging: ImageModerator = { check: async () => ({ outcome: "flagged", category: "sexual_content", severity: "low" }), enabledFor: async () => true };
    await expect(createOutputModerator({ text, image: flagging }).moderate({ kind: "image", bytes: png, contentType: "image/png" }, context)).resolves.toEqual({
      decision: "flag",
      category: "sexual_content",
      severity: "low",
      source: "classifier",
    });
  });

  it("withholds an AI image while moderation is off, and still moderates text the old way", async () => {
    const moderator = createOutputModerator({ text, image: unavailableImageModerator });
    await expect(moderator.moderate({ kind: "image", bytes: png, contentType: "image/png" }, context)).resolves.toEqual({ decision: "block", category: "image_moderation_not_configured" });
    await expect(moderator.moderate({ kind: "text", text: "What color is the dragon?" }, context)).resolves.toEqual({ decision: "allow" });
    await expect(moderator.moderate({ kind: "audio", bytes: png, contentType: "audio/mpeg" }, context)).resolves.toMatchObject({ decision: "block" });
  });

  it("serverImageModerator is null (nothing to check with) under today's committed registry, even with the flag on and Azure allowlisted", async () => {
    const env = {
      APP_ENV: "staging",
      AI_GATEWAY_ID: "storybook-studio-staging",
      AI_GATEWAY_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
      AI_GATEWAY_TOKEN: "test-gateway-token-not-real-000",
      AI_ENABLED_PROVIDERS: "azure-content-safety",
    };
    const http = recordingFetch(() => azureAnswer({}));
    expect(serverImageModerator({ env, flags: await flagsWith([imageModerationFlag]), fetch: http.fetch, logger: quiet })).toBeNull();
    expect(http.calls).toHaveLength(0);
    // Signed (in a test registry) and allowlisted: a moderator, which still needs the flag on.
    const signed = serverImageModerator({ env, flags: await flagsWith([]), fetch: http.fetch, logger: quiet, registry: signedAzureRegistry });
    await expect(signed?.check({ bytes: png, contentType: "image/png" }, family)).resolves.toEqual({ outcome: "unavailable", reason: "switched_off" });
    const on = serverImageModerator({ env, flags: await flagsWith([imageModerationFlag]), fetch: http.fetch, logger: quiet, registry: signedAzureRegistry });
    await expect(on?.check({ bytes: png, contentType: "image/png" }, family)).resolves.toEqual({ outcome: "passed" });
    expect(http.calls).toHaveLength(1);
  });

  it("createServerAiClient withholds a Magic Polish image and records no flag while image moderation is off", async () => {
    const env = {
      APP_ENV: "staging",
      AI_GATEWAY_ID: "storybook-studio-staging",
      AI_GATEWAY_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
      AI_GATEWAY_TOKEN: "test-gateway-token-not-real-000",
      AI_ENABLED_PROVIDERS: "openai",
    };
    const flagged: unknown[] = [];
    const used: unknown[] = [];
    const data: AiDataAccess = {
      getAiLevelForPage: async () => ({ aiLevel: "full", scope: { familyId: "fam_test_1", bookId: "book_test_1", childProfileId: "kid_test_1" } }),
      consumeAiQuota: async () => ({ allowed: true }),
      recordAiUse: async (input) => void used.push(input),
      recordAiModerationFlag: async (input) => void flagged.push(input),
    };
    const signedOpenAi = { ...vendorTerms, openai: { ...vendorTerms.openai, noTraining: true, minimalRetention: true, minorsPermitted: true, signedOn: "2026-12-01" } };
    const client = createServerAiClient({
      env,
      flags: await flagsWith([aiKillSwitchFlag, ...Object.values(aiFeatureFlags), imageModerationFlag]),
      data,
      fetch: recordingFetch(() => new Response(png)).fetch,
      logger: quiet,
      registry: signedOpenAi,
    });
    await expect(
      client.run({
        context: { feature: "magic_polish", familyId: "fam_test_1", childProfileId: "kid_test_1", bookId: "book_test_1", pageId: "page_test_1" },
        childInput: { kind: "drawing", assetId: "asset_test_1" },
        provider: "openai",
        model: "image-test-model",
        path: "v1/images/edits",
        body: { image: "asset_test_1" },
        readOutput: async (r) => ({ kind: "image", bytes: new Uint8Array(await r.arrayBuffer()), contentType: "image/png" }),
      }),
    ).rejects.toMatchObject({ name: "AiOutputBlockedError" });
    expect(flagged).toHaveLength(0);
    expect(used).toHaveLength(0);
  });
});
