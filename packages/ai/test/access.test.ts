import { createFamilyKeyer, createFlagEvaluator, createInMemoryFlagProvider, type FlagEvaluator } from "@storybook-studio/flags";
import { describe, expect, it } from "vitest";
import { aiFeatureFlags, aiFeatures, aiKillSwitchFlag, createAiAccessCheck, createAiClient, type AiCallContext, type AiFeature } from "../src";
import { allowAll, memoryFlagRecorder, memoryRecorder, recordingFetch, signedAnthropicRegistry, storyCoachRequest, syntheticConfig, unlimited } from "./helpers";

// The AI access check (SS-36): the parent's AI level from D1, and the flags,
// which can only turn AI off. Synthetic IDs only; no real flag provider.

const secret = "synthetic-test-secret-that-is-long-enough-0123456789";
const quiet = { log: () => {} };

function context(feature: AiFeature = "story_coach"): AiCallContext {
  return { feature, familyId: "fam_test_1", childProfileId: "kid_test_1", bookId: "book_test_1", pageId: "page_test_1" };
}

async function flagsWith(on: readonly string[]): Promise<FlagEvaluator> {
  const rules = Object.fromEntries(on.map((f) => [f, true]));
  return createFlagEvaluator({ provider: createInMemoryFlagProvider(rules), familyKeyer: await createFamilyKeyer(secret), environment: "staging", logger: quiet });
}

const allOn = [aiKillSwitchFlag, ...Object.values(aiFeatureFlags)];

/** What the D1 read gives for the synthetic call: the level, and the call's own family, book and child. */
const scope = { familyId: "fam_test_1", bookId: "book_test_1", childProfileId: "kid_test_1" };
function lvl(aiLevel: unknown, overrides: Partial<Record<keyof typeof scope, unknown>> = {}) {
  return { aiLevel, scope: { ...scope, ...overrides } };
}

describe("createAiAccessCheck", () => {
  it("has a rollout flag for every AI feature", () => {
    for (const feature of aiFeatures) expect(aiFeatureFlags[feature]).toMatch(/^ai-/);
  });

  it("allows with the D1 level when the kill switch and the feature's flag are on", async () => {
    const check = createAiAccessCheck({ readAiLevel: async () => lvl("light"), flags: await flagsWith(allOn), logger: quiet });
    expect(await check.authorize(context())).toEqual({ allowed: true, aiLevel: "light" });
  });

  it("never raises the level: flags all on, the parent's Off stays Off", async () => {
    const check = createAiAccessCheck({ readAiLevel: async () => lvl("off"), flags: await flagsWith(allOn), logger: quiet });
    expect(await check.authorize(context())).toEqual({ allowed: false });
  });

  it("refuses every feature when the global kill switch is off", async () => {
    const check = createAiAccessCheck({ readAiLevel: async () => lvl("full"), flags: await flagsWith(Object.values(aiFeatureFlags)), logger: quiet });
    for (const feature of aiFeatures) expect(await check.authorize(context(feature))).toEqual({ allowed: false });
  });

  it("refuses only the feature whose flag is off", async () => {
    const check = createAiAccessCheck({
      readAiLevel: async () => lvl("full"),
      flags: await flagsWith(allOn.filter((f) => f !== "ai-magic-polish")),
      logger: quiet,
    });
    expect(await check.authorize(context("magic_polish"))).toEqual({ allowed: false });
    expect(await check.authorize(context("story_coach"))).toEqual({ allowed: true, aiLevel: "full" });
  });

  it("parent writing help (SS-80): allowed for a parent (no acting child), refused for any call carrying a child", async () => {
    const parentScope = { ...scope, childProfileId: null };
    const parentCheck = createAiAccessCheck({ readAiLevel: async () => ({ aiLevel: "full", scope: parentScope }), flags: await flagsWith(allOn), logger: quiet });
    expect(await parentCheck.authorize({ ...context("parent_writing_help"), childProfileId: null })).toEqual({ allowed: true, aiLevel: "full" });
    let read = false;
    const childCheck = createAiAccessCheck({
      readAiLevel: async () => {
        read = true;
        return lvl("full");
      },
      flags: await flagsWith(allOn),
      logger: quiet,
    });
    expect(await childCheck.authorize(context("parent_writing_help"))).toEqual({ allowed: false });
    expect(await childCheck.authorize(context("page_draft"))).toEqual({ allowed: false });
    expect(await childCheck.authorize(context("story_draft"))).toEqual({ allowed: false });
    expect(read).toBe(false);
  });

  it("refuses without flags configured", async () => {
    const check = createAiAccessCheck({ readAiLevel: async () => lvl("full"), flags: null, logger: quiet });
    expect(await check.authorize(context())).toEqual({ allowed: false });
  });

  it("refuses when the level lookup throws, or returns something unknown", async () => {
    const flags = await flagsWith(allOn);
    const throws = createAiAccessCheck({ readAiLevel: async () => { throw new Error("denied"); }, flags, logger: quiet });
    expect(await throws.authorize(context())).toEqual({ allowed: false });
    for (const aiLevel of [undefined, null, "FULL", "max", 2]) {
      const odd = createAiAccessCheck({ readAiLevel: async () => lvl(aiLevel), flags, logger: quiet });
      expect(await odd.authorize(context())).toEqual({ allowed: false });
    }
  });

  it("refuses a call whose context disagrees with where D1 says it lands (SS-82)", async () => {
    const flags = await flagsWith(allOn);
    for (const read of [
      lvl("full", { familyId: "fam_other" }),
      lvl("full", { bookId: "book_other" }),
      lvl("full", { childProfileId: null }),
      lvl("full", { childProfileId: "kid_other" }),
      { aiLevel: "full" },
      { aiLevel: "full", scope: null },
      null,
    ]) {
      const check = createAiAccessCheck({ readAiLevel: async () => read as never, flags, logger: quiet });
      expect(await check.authorize(context())).toEqual({ allowed: false });
    }
    // A parent's call (no acting child) matches a D1 scope with no child.
    const parentCall = { ...context(), childProfileId: null };
    const check = createAiAccessCheck({ readAiLevel: async () => lvl("light", { childProfileId: null }), flags, logger: quiet });
    expect(await check.authorize(parentCall)).toEqual({ allowed: true, aiLevel: "light" });
  });

  it("refuses when flag evaluation throws", async () => {
    const flags: FlagEvaluator = { isEnabled: async () => { throw new Error("boom"); } };
    const check = createAiAccessCheck({ readAiLevel: async () => lvl("full"), flags, logger: quiet });
    expect(await check.authorize(context())).toEqual({ allowed: false });
  });

  it("logs the feature and error class only, no IDs", async () => {
    const lines: string[] = [];
    const logger = { log: (_l: string, event: string, fields?: Readonly<Record<string, unknown>>) => void lines.push(JSON.stringify({ event, fields })) };
    const check = createAiAccessCheck({ readAiLevel: async () => { throw new TypeError("x"); }, flags: await flagsWith(allOn), logger });
    await check.authorize(context());
    expect(lines.join("\n")).not.toMatch(/fam_test_1|kid_test_1|book_test_1|page_test_1/);
  });

  it("plugs into the client: a Full level with Magic Polish's flag off is refused before any gateway call", async () => {
    const { calls, fetch } = recordingFetch();
    const client = createAiClient({
      config: syntheticConfig,
      accessCheck: createAiAccessCheck({ readAiLevel: async () => lvl("light"), flags: await flagsWith([aiKillSwitchFlag]), logger: quiet }),
      rateLimiter: unlimited,
      moderator: allowAll,
      flagRecorder: memoryFlagRecorder(),
      useRecorder: memoryRecorder(),
      fetch,
      registry: signedAnthropicRegistry,
      logger: quiet,
    });
    await expect(client.run(storyCoachRequest())).rejects.toMatchObject({ reason: "access_denied" });
    expect(calls).toHaveLength(0);
  });
});
