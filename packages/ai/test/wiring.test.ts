import { createFamilyKeyer, createFlagEvaluator, createInMemoryFlagProvider, type FlagEvaluator } from "@storybook-studio/flags";
import { describe, expect, it } from "vitest";
import { aiFeatureFlags, aiKillSwitchFlag, createServerAiClient, type AiDataAccess, type AiLevelRead } from "../src";
import { allowAll, magicPolishTestDeps, magicPolishTestRequest, recordingFetch, signedAnthropicRegistry, storyCoachRequest } from "./helpers";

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
  const calls = { level: [] as string[], quota: [] as { pageId: string; units: number }[], use: [] as unknown[], flags: [] as unknown[] };
  const read: AiLevelRead = { aiLevel: level, scope: { familyId: "fam_test_1", bookId: "book_test_1", childProfileId: "kid_test_1" } };
  const data: AiDataAccess = {
    getAiLevelForPage: async ({ pageId }) => (calls.level.push(pageId), read),
    consumeAiQuota: async (input) => (calls.quota.push(input), { allowed: true }),
    recordAiUse: async (input) => void calls.use.push(input),
    recordAiModerationFlag: async (input) => void calls.flags.push(input),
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
    const mp = createServerAiClient({
      env: { ...env, AI_ENABLED_PROVIDERS: "anthropic,openai" },
      flags: await flagsWith(allOn),
      data,
      moderator: allowAll,
      fetch: http.fetch,
      now: () => at,
      logger: quiet,
      registry: magicPolishTestDeps.registry!,
    });
    await expect(mp.run(magicPolishTestRequest())).rejects.toMatchObject({ reason: "ai_level_too_low" });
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

  it("moderates with the real text moderator by default: clean text is released", async () => {
    const { data, calls } = fakeData("full");
    const out = await (await client(data, { moderate: false, fetch: recordingFetch().fetch })).run(storyCoachRequest());
    expect(out.outcome).toBe("released");
    expect(calls.flags).toHaveLength(0);
    expect(calls.use).toHaveLength(1);
  });

  it("replaces flagged text with the fallback and records the flag (category, feature, page, time) in D1", async () => {
    const { data, calls } = fakeData("full");
    const http = recordingFetch(() => Response.json({ text: "What is your home address?" }));
    const out = await (await client(data, { moderate: false, fetch: http.fetch })).run(storyCoachRequest());
    expect(out.outcome).toBe("replaced");
    expect(out.content.kind === "text" && out.content.text).not.toMatch(/address/i);
    expect(calls.flags).toEqual([{ pageId: "page_test_1", feature: "story_coach", category: "personal_info", flaggedAt: at }]);
    expect(calls.use).toHaveLength(1);
  });

  it("withholds the output when the flag can't be recorded", async () => {
    const { data } = fakeData("full", { recordAiModerationFlag: async () => Promise.reject(new Error("AccessDeniedError")) });
    const http = recordingFetch(() => Response.json({ text: "Call 555-010-0199 now" }));
    await expect((await client(data, { moderate: false, fetch: http.fetch })).run(storyCoachRequest())).rejects.toMatchObject({
      name: "AiOutputBlockedError",
      category: "flag_record_failed",
    });
  });

  it("uses a passed classifier after the local checks", async () => {
    const { data, calls } = fakeData("full");
    const classifier = { classify: async () => ({ flagged: true as const, category: "violence" as const, severity: "high" as const }) };
    const out = await createServerAiClient({ env, flags: await flagsWith(allOn), data, classifier, fetch: recordingFetch().fetch, now: () => at, logger: quiet, registry: signedAnthropicRegistry }).run(storyCoachRequest());
    expect(out.outcome).toBe("replaced");
    expect(calls.flags).toEqual([expect.objectContaining({ category: "violence" })]);
  });

  it("refuses everything with flags off (today, until SS-169) or without gateway config", async () => {
    const { data } = fakeData("full");
    await expect((await client(data, { flags: null })).run(storyCoachRequest())).rejects.toMatchObject({ reason: "access_denied" });
    const local = createServerAiClient({ env: { APP_ENV: "local" }, flags: await flagsWith(allOn), data, moderator: allowAll, logger: quiet });
    await expect(local.run(storyCoachRequest())).rejects.toMatchObject({ reason: "not_configured" });
  });
});
