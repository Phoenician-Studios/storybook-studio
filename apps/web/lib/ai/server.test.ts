import { beforeEach, describe, expect, it, vi } from "vitest";

// The request's AI client (SS-82): the data-access functions are bound to
// the verified actor, and with no flag provider (until SS-169) every call is
// refused before any D1 quota or gateway call. Synthetic data only.

const getBindings = vi.fn();
const getAiLevelForPage = vi.fn();
const consumeAiQuota = vi.fn();
const recordAiUse = vi.fn();
const recordAiModerationFlag = vi.fn();
vi.mock("@/lib/bindings", () => ({ getBindings: () => getBindings() }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  getAiLevelForPage: (...args: unknown[]) => getAiLevelForPage(...args),
  consumeAiQuota: (...args: unknown[]) => consumeAiQuota(...args),
  recordAiUse: (...args: unknown[]) => recordAiUse(...args),
  recordAiModerationFlag: (...args: unknown[]) => recordAiModerationFlag(...args),
}));

const { aiFeatures, textModerationCategories } = await import("@storybook-studio/ai");
const { aiUseFeatures, moderationCategories } = await import("@storybook-studio/db/access");
const { aiClientFor, aiDataAccessFor } = await import("./server");

const db = { synthetic: true };
const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const settings = {
  APP_ENV: "staging",
  AI_GATEWAY_ID: "storybook-studio-staging",
  AI_GATEWAY_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  AI_GATEWAY_TOKEN: "test-gateway-token-not-real-000",
  AI_ENABLED_PROVIDERS: "anthropic",
  FLAG_CONTEXT_SECRET: "synthetic-test-secret-that-is-long-enough-0123456789",
};

beforeEach(() => {
  for (const fn of [getBindings, getAiLevelForPage, consumeAiQuota, recordAiUse, recordAiModerationFlag]) fn.mockReset();
  getBindings.mockResolvedValue({ db, aiSettings: settings });
  getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope: { familyId: "fam-a", bookId: "book-a", childProfileId: "child-a" } });
});

describe("AI client wiring (SS-82)", () => {
  it("the AI-use log takes exactly the AI client's features", () => {
    expect([...aiUseFeatures].sort()).toEqual([...aiFeatures].sort());
  });

  it("every AI text moderation category can be stored as a moderation flag (SS-159)", () => {
    for (const category of textModerationCategories) expect(moderationCategories).toContain(category);
  });

  it("binds every data-access function to the verified actor and this request's database", async () => {
    const data = aiDataAccessFor({ db: db as never, actor: childA });
    await data.getAiLevelForPage({ pageId: "page-a" });
    await data.consumeAiQuota({ pageId: "page-a", units: 1 });
    const occurredAt = new Date("2026-12-14T12:00:00Z");
    await data.recordAiUse({ pageId: "page-a", feature: "story_coach", provider: "anthropic", model: "m", occurredAt });
    expect(getAiLevelForPage).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-a" });
    expect(consumeAiQuota).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-a", units: 1 });
    expect(recordAiUse).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-a", feature: "story_coach", provider: "anthropic", model: "m", occurredAt });
    await data.recordAiModerationFlag({ pageId: "page-a", feature: "word_helper", category: "profanity", flaggedAt: occurredAt });
    expect(recordAiModerationFlag).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-a", feature: "word_helper", category: "profanity", flaggedAt: occurredAt });
  });

  it("refuses every call today (no vendor with signed terms, SS-116; no flag provider, SS-169) before any quota, log or model call", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const client = await aiClientFor(childA);
    await expect(
      client.run({
        context: { feature: "story_coach", familyId: "fam-a", childProfileId: "child-a", bookId: "book-a", pageId: "page-a" },
        childInput: { kind: "text", text: "The synthetic dragon sat down." },
        provider: "anthropic",
        model: "claude-test-model",
        path: "v1/messages",
        body: {},
        readOutput: async () => ({ kind: "text", text: "?" }),
      }),
    ).rejects.toMatchObject({ reason: "provider_not_enabled" });
    expect(consumeAiQuota).not.toHaveBeenCalled();
    expect(recordAiUse).not.toHaveBeenCalled();
    expect(recordAiModerationFlag).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
