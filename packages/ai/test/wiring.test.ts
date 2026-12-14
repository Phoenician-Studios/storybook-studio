import { createFamilyKeyer, createFlagEvaluator, createInMemoryFlagProvider, type FlagEvaluator } from "@storybook-studio/flags";
import { describe, expect, it } from "vitest";
import { aiFeatureFlags, aiKillSwitchFlag, createServerAiClient, type AiDataAccess, type AiLevelRead } from "../src";
import { allowAll, recordingFetch, signedAnthropicRegistry, storyCoachRequest } from "./helpers";

// createServerAiClient (SS-82): the D1 level read, quota and AI-use log
// plugged into the client, with fakes for the data-access functions.
// Synthetic IDs, words and token only; no real gateway or flag provider.

const quiet = { log: () => {} };
const secret = "synthetic-test-secret-that-is-long-enough-0123456789";
const env = {
  APP_ENV: "staging",
  AI_GATEWAY_ID: "storybook-studio-staging",
  AI_GATEWAY_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  AI_GATEWAY_TOKEN: "test-gateway-token-not-real-000",
  AI_ENABLED_PROVIDERS: "anthropic",
};
const at = new Date("2026-12-14T12:00:00Z");

async function flagsWith(on: readonly string[]): Promise<FlagEvaluator> {
  const rules = Object.fromEntries(on.map((f) => [f, true]));
  return createFlagEvaluator({ provider: createInMemoryFlagProvider(rules), familyKeyer: await createFamilyKeyer(secret), environment: "staging", logger: quiet });
}
const allOn = [aiKillSwitchFlag, ...Object.values(aiFeatureFlags)];

function fakeData(level: string, overrides: Partial<AiDataAccess> = {}) {
  const calls = { level: [] as string[], quota: [] as { pageId: string; units: number }[], use: [] as unknown[] };
  const read: AiLevelRead = { aiLevel: level, scope: { familyId: "fam_test_1", bookId: "book_test_1", childProfileId: "kid_test_1" } };
  const data: AiDataAccess = {
    getAiLevelForPage: async ({ pageId }) => (calls.level.push(pageId), read),
    consumeAiQuota: async (input) => (calls.quota.push(input), { allowed: true }),
    recordAiUse: async (input) => void calls.use.push(input),
    ...overrides,
  };
  return { data, calls };
}

async function client(data: AiDataAccess, opts: { flags?: FlagEvaluator | null; moderate?: boolean; fetch?: typeof fetch } = {}) {
  return createServerAiClient({
    env,
    flags: opts.flags === undefined ? await flagsWith(allOn) : opts.flags,
    data,
    ...(opts.moderate === false ? {} : { moderator: allowAll }),
    ...(opts.fetch === undefined ? {} : { fetch: opts.fetch }),
    now: () => at,
    logger: quiet,
    registry: signedAnthropicRegistry,
  });
}

describe("createServerAiClient", () => {
  it("reads the level, uses the quota, calls the gateway and logs the use (feature, page, provider, model, time)", async () => {
    const { data, calls } = fakeData("light");
    const http = recordingFetch();
    const out = await (await client(data, { fetch: http.fetch })).run(storyCoachRequest());
    expect(out.content).toEqual({ kind: "text", text: "What is the dragon afraid of?" });
    expect(out.label.text).toBe("AI helper");
    expect(calls.level).toEqual(["page_test_1"]);
    expect(calls.quota).toEqual([{ pageId: "page_test_1", units: 1 }]);
    expect(calls.use).toEqual([{ pageId: "page_test_1", feature: "story_coach", provider: "anthropic", model: "claude-test-model", occurredAt: at }]);
    expect(http.calls).toHaveLength(1);
  });

  it("Off disables every model call: refused before the quota or the gateway", async () => {
    const { data, calls } = fakeData("off");
    const http = recordingFetch();
    await expect((await client(data, { fetch: http.fetch })).run(storyCoachRequest())).rejects.toMatchObject({ reason: "access_denied" });
    expect(calls.quota).toHaveLength(0);
    expect(http.calls).toHaveLength(0);
    expect(calls.use).toHaveLength(0);
  });

  it("refuses a feature above the child's level (Light can't use Magic Polish)", async () => {
    const { data, calls } = fakeData("light");
    const http = recordingFetch();
    const request = storyCoachRequest({ context: { ...storyCoachRequest().context, feature: "magic_polish" } });
    await expect((await client(data, { fetch: http.fetch })).run(request)).rejects.toMatchObject({ reason: "ai_level_too_low" });
    expect(calls.quota).toHaveLength(0);
    expect(http.calls).toHaveLength(0);
  });

  it("refuses when the D1 read is denied (no consent, wrong family...)", async () => {
    const { data } = fakeData("full", { getAiLevelForPage: async () => Promise.reject(new Error("AccessDeniedError")) });
    const http = recordingFetch();
    await expect((await client(data, { fetch: http.fetch })).run(storyCoachRequest())).rejects.toMatchObject({ reason: "access_denied" });
    expect(http.calls).toHaveLength(0);
  });

  it("refuses when the quota is used up, or the quota check fails", async () => {
    for (const consumeAiQuota of [async () => ({ allowed: false }), async () => Promise.reject(new Error("d1 down")), async () => ({}) as never]) {
      const { data } = fakeData("full", { consumeAiQuota });
      const http = recordingFetch();
      await expect((await client(data, { fetch: http.fetch })).run(storyCoachRequest())).rejects.toMatchObject({ reason: "rate_limited" });
      expect(http.calls).toHaveLength(0);
    }
  });

  it("withholds the output when the AI-use log can't be written", async () => {
    const { data } = fakeData("full", { recordAiUse: async () => Promise.reject(new Error("AccessDeniedError")) });
    await expect((await client(data, { fetch: recordingFetch().fetch })).run(storyCoachRequest())).rejects.toMatchObject({ name: "AiUseLogError" });
  });

  it("blocks every output until SS-83 wires a moderator, and logs nothing then", async () => {
    const { data, calls } = fakeData("full");
    await expect((await client(data, { moderate: false, fetch: recordingFetch().fetch })).run(storyCoachRequest())).rejects.toMatchObject({
      category: "no_moderator_configured",
    });
    expect(calls.use).toHaveLength(0);
  });

  it("refuses everything with flags off (today, until SS-169) or without gateway config", async () => {
    const { data } = fakeData("full");
    await expect((await client(data, { flags: null })).run(storyCoachRequest())).rejects.toMatchObject({ reason: "access_denied" });
    const local = createServerAiClient({ env: { APP_ENV: "local" }, flags: await flagsWith(allOn), data, moderator: allowAll, logger: quiet });
    await expect(local.run(storyCoachRequest())).rejects.toMatchObject({ reason: "not_configured" });
  });
});
