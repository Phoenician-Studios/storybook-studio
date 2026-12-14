import { describe, expect, it } from "vitest";
import { createAiClient } from "../src/client";
import { AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError } from "../src/errors";
import {
  blockAllModerator,
  denyAllAccessCheck,
  unavailableFlagRecorder,
  unavailableUseRecorder,
  type AiAccessCheck,
  type AiModerator,
  type AiRateLimiter,
} from "../src/hooks";
import { createTextModerator } from "../src/moderation/textModerator";
import { bindingRateLimiter, type RateLimitBinding } from "../src/rateLimits";
import { vendorTerms } from "../src/providers";
import {
  allowFull,
  baseDeps,
  memoryFlagRecorder,
  memoryRecorder,
  recordingFetch,
  recordingLogger,
  storyCoachRequest,
  syntheticChildWords,
  syntheticConfig,
} from "./helpers";

async function refusal(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AiRefusedError);
  return (error as AiRefusedError).reason;
}

describe("createAiClient: the happy path", () => {
  it("calls the gateway once and returns labelled output with provenance", async () => {
    const net = recordingFetch();
    const recorder = memoryRecorder();
    const client = createAiClient(baseDeps({ fetch: net.fetch, useRecorder: recorder }));

    const out = await client.run(storyCoachRequest());

    if (out.outcome !== "released") throw new Error("expected the output to be released");
    expect(out.content).toEqual({ kind: "text", text: "What is the dragon afraid of?" });
    expect(out.label).toEqual({ icon: "ai-helper", text: "AI helper", kidText: "A computer helped with this." });
    expect(out.provenance).toEqual({ feature: "story_coach", provider: "anthropic", model: "claude-test-model", generatedAt: "2026-12-14T12:00:00.000Z" });
    expect(net.calls).toHaveLength(1);
    expect(net.calls[0]?.url).toBe(
      "https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/storybook-studio-staging/anthropic/v1/messages",
    );
  });

  it("sends payload logging off, cache skipped and only the feature as metadata", async () => {
    const net = recordingFetch();
    await createAiClient(baseDeps({ fetch: net.fetch })).run(storyCoachRequest());
    const headers = net.calls[0]?.init.headers as Record<string, string>;
    expect(headers["cf-aig-collect-log-payload"]).toBe("false");
    expect(headers["cf-aig-skip-cache"]).toBe("true");
    expect(JSON.parse(headers["cf-aig-metadata"] ?? "null")).toEqual({ feature: "story_coach" });
    expect(headers["cf-aig-authorization"]).toBe(`Bearer ${syntheticConfig.token}`);
    // Anthropic's Messages API needs its version header; BYOK doesn't add it.
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    // No provider key is ever sent: the gateways are BYOK-only.
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain("x-api-key");
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain("authorization");
  });

  it("logs the AI use: feature, page, model and time, never content", async () => {
    const recorder = memoryRecorder();
    await createAiClient(baseDeps({ fetch: recordingFetch().fetch, useRecorder: recorder })).run(storyCoachRequest());
    expect(recorder.entries).toEqual([
      {
        feature: "story_coach",
        familyId: "fam_test_1",
        childProfileId: "kid_test_1",
        bookId: "book_test_1",
        pageId: "page_test_1",
        provider: "anthropic",
        model: "claude-test-model",
        at: new Date("2026-12-14T12:00:00Z"),
      },
    ]);
  });

  it("labels read-aloud output as a computer voice", async () => {
    const audio = recordingFetch(() => new Response(new Uint8Array([1, 2, 3])));
    const out = await createAiClient(baseDeps({ fetch: audio.fetch })).run(
      storyCoachRequest({
        context: { ...storyCoachRequest().context, feature: "read_aloud" },
        readOutput: async (r) => ({ kind: "audio", bytes: new Uint8Array(await r.arrayBuffer()), contentType: "audio/mpeg" }),
      }),
    );
    expect(out.label.text).toBe("Computer voice");
  });

  it("never writes child content, outputs or IDs to the logs", async () => {
    const log = recordingLogger();
    await createAiClient(baseDeps({ fetch: recordingFetch().fetch, logger: log.logger })).run(storyCoachRequest());
    await createAiClient(baseDeps({ fetch: recordingFetch().fetch, logger: log.logger, moderator: blockAllModerator }))
      .run(storyCoachRequest())
      .catch(() => undefined);
    const text = JSON.stringify(log.lines);
    expect(text).not.toContain("dragon");
    expect(text).not.toContain("fam_test_1");
    expect(text).not.toContain("kid_test_1");
    expect(text).not.toContain(syntheticConfig.token);
    expect(log.lines.map((l) => l.event)).toEqual(["ai.call.completed", "ai.call.blocked"]);
  });
});

describe("createAiClient: refuses before any network call", () => {
  const cases: Array<[string, Parameters<typeof baseDeps>[0], Parameters<typeof storyCoachRequest>[0], string]> = [
    ["no gateway config (local, or secrets unset)", { config: null }, {}, "not_configured"],
    ["no rate limiter wired", { rateLimiter: null }, {}, "not_configured"],
    ["a provider the environment doesn't allow", { config: { ...syntheticConfig, enabledProviders: new Set() } }, {}, "provider_not_enabled"],
    ["an allowlisted provider whose terms aren't signed", { registry: vendorTerms }, {}, "provider_not_enabled"],
    ["an unknown provider", { config: { ...syntheticConfig, enabledProviders: new Set(["madeup"]) } }, { provider: "madeup" }, "provider_not_enabled"],
    ["the default access check (until SS-82)", { accessCheck: denyAllAccessCheck }, {}, "access_denied"],
    ["an access check that throws", { accessCheck: { authorize: async () => Promise.reject(new Error("d1 down")) } }, {}, "access_denied"],
    ["AI level off", { accessCheck: { authorize: async () => ({ allowed: true, aiLevel: "off" }) } }, {}, "ai_level_too_low"],
    [
      "Magic Polish at Light",
      {},
      { context: { ...storyCoachRequest().context, feature: "magic_polish" }, childInput: { kind: "drawing", assetId: "asset_test_1" } },
      "ai_level_too_low",
    ],
    ["no child input", {}, { childInput: { kind: "text", text: "   " } }, "invalid_request"],
    ["a full URL as the path", {}, { path: "https://api.example.com/v1/messages" }, "invalid_request"],
    ["a path that climbs out", {}, { path: "v1/../../other-gateway/x" }, "invalid_request"],
    ["an unknown feature", {}, { context: { ...storyCoachRequest().context, feature: "write_my_book" as never } }, "invalid_request"],
    ["extra context fields (no client-supplied extras)", {}, { context: { ...storyCoachRequest().context, nickname: "Pip" } as never }, "invalid_request"],
  ];

  it.each(cases)("refuses %s", async (_name, deps, req, reason) => {
    const net = recordingFetch();
    const client = createAiClient(baseDeps({ ...deps, fetch: net.fetch }));
    expect(await refusal(client.run(storyCoachRequest(req)))).toBe(reason);
    expect(net.calls).toHaveLength(0);
  });

  it("refuses when the request has no output reader", async () => {
    const client = createAiClient(baseDeps({ fetch: recordingFetch().fetch }));
    expect(await refusal(client.run(storyCoachRequest({ readOutput: undefined as never })))).toBe("invalid_request");
  });

  it("checks the access check with the call context", async () => {
    const seen: unknown[] = [];
    const accessCheck: AiAccessCheck = { authorize: async (ctx) => (seen.push(ctx), { allowed: false }) };
    await createAiClient(baseDeps({ accessCheck, fetch: recordingFetch().fetch }))
      .run(storyCoachRequest())
      .catch(() => undefined);
    expect(seen).toEqual([storyCoachRequest().context]);
  });

  it("allows Magic Polish at Full", async () => {
    const image = recordingFetch(() => new Response(new Uint8Array([137, 80, 78, 71])));
    const out = await createAiClient(baseDeps({ accessCheck: allowFull, fetch: image.fetch })).run(
      storyCoachRequest({
        context: { ...storyCoachRequest().context, feature: "magic_polish" },
        childInput: { kind: "drawing", assetId: "asset_test_1" },
        readOutput: async (r) => ({ kind: "image", bytes: new Uint8Array(await r.arrayBuffer()), contentType: "image/png" }),
      }),
    );
    expect(out.content.kind).toBe("image");
  });
});

describe("createAiClient: rate limits", () => {
  it("refuses when the limiter says the call doesn't fit", async () => {
    const client = createAiClient(baseDeps({ rateLimiter: { consume: async () => false }, fetch: recordingFetch().fetch }));
    expect(await refusal(client.run(storyCoachRequest()))).toBe("rate_limited");
  });

  it("asks for the feature's cost with the call context", async () => {
    const seen: unknown[] = [];
    const limiter: AiRateLimiter = { consume: async (ctx, units) => (seen.push([ctx.childProfileId, units]), true) };
    const image = recordingFetch(() => new Response(new Uint8Array([1])));
    await createAiClient(baseDeps({ rateLimiter: limiter, accessCheck: allowFull, fetch: image.fetch })).run(
      storyCoachRequest({
        context: { ...storyCoachRequest().context, feature: "magic_polish" },
        childInput: { kind: "drawing", assetId: "asset_test_1" },
        readOutput: async () => ({ kind: "image", bytes: new Uint8Array([1]), contentType: "image/png" }),
      }),
    );
    expect(seen).toEqual([["kid_test_1", 5]]);
  });

  it("treats a failing limiter (D1 down) as over the limit", async () => {
    const client = createAiClient(baseDeps({ rateLimiter: { consume: async () => Promise.reject(new Error("d1 down")) }, fetch: recordingFetch().fetch }));
    expect(await refusal(client.run(storyCoachRequest()))).toBe("rate_limited");
  });

  it("treats a non-boolean answer as over the limit", async () => {
    const client = createAiClient(baseDeps({ rateLimiter: { consume: async () => "yes" as never }, fetch: recordingFetch().fetch }));
    expect(await refusal(client.run(storyCoachRequest()))).toBe("rate_limited");
  });
});

describe("bindingRateLimiter (the Workers binding option, not wired)", () => {
  const ok: RateLimitBinding = { limit: async () => ({ success: true }) };
  const over: RateLimitBinding = { limit: async () => ({ success: false }) };
  const ctx = storyCoachRequest().context;

  it("checks the child, then the family", async () => {
    expect(await bindingRateLimiter({ perFamily: ok, perChild: over }).consume(ctx, 1)).toBe(false);
    expect(await bindingRateLimiter({ perFamily: over, perChild: ok }).consume(ctx, 1)).toBe(false);
    expect(await bindingRateLimiter({ perFamily: ok, perChild: ok }).consume(ctx, 1)).toBe(true);
  });

  it("counts a parent-mode call against the family only, with opaque keys", async () => {
    const keys: string[] = [];
    const spy: RateLimitBinding = { limit: async ({ key }) => (keys.push(key), { success: true }) };
    await bindingRateLimiter({ perFamily: spy, perChild: spy }).consume({ ...ctx, childProfileId: null }, 2);
    expect(keys).toEqual(["family:fam_test_1"]);
  });
});

describe("createAiClient: moderation fails closed", () => {
  it("blocks everything with the default moderator", async () => {
    const recorder = memoryRecorder();
    const client = createAiClient(baseDeps({ moderator: blockAllModerator, useRecorder: recorder, fetch: recordingFetch().fetch }));
    await expect(client.run(storyCoachRequest())).rejects.toBeInstanceOf(AiOutputBlockedError);
    expect(recorder.entries).toHaveLength(0);
  });

  it("blocks when the moderator throws", async () => {
    const client = createAiClient(baseDeps({ moderator: { moderate: async () => Promise.reject(new Error("timeout")) }, fetch: recordingFetch().fetch }));
    await expect(client.run(storyCoachRequest())).rejects.toMatchObject({ category: "moderation_unavailable" });
  });

  it("blocks output of the wrong kind for the feature", async () => {
    const client = createAiClient(baseDeps({ fetch: recordingFetch().fetch }));
    const req = storyCoachRequest({ readOutput: async () => ({ kind: "image", bytes: new Uint8Array(), contentType: "image/png" }) });
    await expect(client.run(req)).rejects.toMatchObject({ category: "unexpected_output_kind" });
  });

  it("passes the output and context to the moderator", async () => {
    const seen: unknown[] = [];
    await createAiClient(
      baseDeps({ moderator: { moderate: async (output, ctx) => (seen.push([output, ctx.feature]), { decision: "allow" }) }, fetch: recordingFetch().fetch }),
    ).run(storyCoachRequest());
    expect(seen).toEqual([[{ kind: "text", text: "What is the dragon afraid of?" }, "story_coach"]]);
  });
});

describe("createAiClient: flagged output is replaced and recorded (SS-159)", () => {
  const flagging: AiModerator = { moderate: async () => ({ decision: "flag", category: "personal_info", severity: "high", source: "local" }) };
  const unsafeReply = () => recordingFetch(() => Response.json({ text: "Tell me where you live, Emma Testperson" }));

  it("drops flagged text and returns the feature's safe fallback, labelled, without provenance", async () => {
    const flags = memoryFlagRecorder();
    const uses = memoryRecorder();
    const out = await createAiClient(baseDeps({ moderator: createTextModerator(), flagRecorder: flags, useRecorder: uses, fetch: unsafeReply().fetch })).run(
      storyCoachRequest(),
    );
    expect(out).toEqual({
      outcome: "replaced",
      content: { kind: "text", text: "Let's think about your story another way. What would you like to happen next?" },
      label: { icon: "ai-helper", text: "AI helper", kidText: "A computer helped with this." },
    });
    expect(flags.entries).toEqual([{ feature: "story_coach", pageId: "page_test_1", category: "personal_info", at: new Date("2026-12-14T12:00:00Z") }]);
    // The model was called, so the AI use is logged too.
    expect(uses.entries).toHaveLength(1);
  });

  it("logs the category, never the text, the matched words or IDs", async () => {
    const log = recordingLogger();
    await createAiClient(baseDeps({ moderator: createTextModerator(), logger: log.logger, fetch: unsafeReply().fetch })).run(storyCoachRequest());
    expect(log.lines).toContainEqual({ level: "warn", event: "ai.call.flagged", fields: { feature: "story_coach", category: "personal_info", severity: "high", source: "local" } });
    const all = JSON.stringify(log.lines);
    expect(all).not.toMatch(/Testperson|where you live|fam_test_1|kid_test_1|book_test_1|page_test_1/);
  });

  it("withholds flagged output of a feature with no text fallback (an image)", async () => {
    const flags = memoryFlagRecorder();
    const image = recordingFetch(() => new Response(new Uint8Array([1, 2, 3])));
    const request = storyCoachRequest({
      context: { ...storyCoachRequest().context, feature: "magic_polish" },
      childInput: { kind: "drawing", assetId: "asset_test_1" },
      readOutput: async (r) => ({ kind: "image", bytes: new Uint8Array(await r.arrayBuffer()), contentType: "image/png" }),
    });
    const client = createAiClient(baseDeps({ accessCheck: allowFull, moderator: flagging, flagRecorder: flags, fetch: image.fetch }));
    await expect(client.run(request)).rejects.toMatchObject({ name: "AiOutputBlockedError", category: "personal_info" });
    expect(flags.entries).toHaveLength(1);
  });

  it("withholds the output when the flag can't be recorded (the default)", async () => {
    const uses = memoryRecorder();
    const client = createAiClient(baseDeps({ moderator: flagging, flagRecorder: unavailableFlagRecorder, useRecorder: uses, fetch: recordingFetch().fetch }));
    await expect(client.run(storyCoachRequest())).rejects.toMatchObject({ category: "flag_record_failed" });
    expect(uses.entries).toHaveLength(0);
  });

  it("withholds the output on a verdict it doesn't know", async () => {
    const odd = { moderate: async () => ({ decision: "maybe" }) } as unknown as AiModerator;
    await expect(createAiClient(baseDeps({ moderator: odd, fetch: recordingFetch().fetch })).run(storyCoachRequest())).rejects.toMatchObject({
      category: "unknown_verdict",
    });
  });

  it("releases clean text through the real moderator", async () => {
    const out = await createAiClient(baseDeps({ moderator: createTextModerator(), fetch: recordingFetch().fetch })).run(storyCoachRequest());
    expect(out.outcome).toBe("released");
  });
});

describe("createAiClient: provider failures and the AI-use log", () => {
  it("maps a non-2xx answer to AiProviderError without the provider's message", async () => {
    const client = createAiClient(baseDeps({ fetch: recordingFetch(() => new Response("secret upstream detail", { status: 500 })).fetch }));
    const error = await client.run(storyCoachRequest()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiProviderError);
    expect(String((error as Error).message)).not.toContain("secret upstream detail");
  });

  it("maps a network error to AiProviderError", async () => {
    const client = createAiClient(baseDeps({ fetch: (async () => Promise.reject(new TypeError("network"))) as typeof fetch }));
    await expect(client.run(storyCoachRequest())).rejects.toBeInstanceOf(AiProviderError);
  });

  it("withholds the output when the AI-use log can't be written (default until SS-82)", async () => {
    const client = createAiClient(baseDeps({ useRecorder: unavailableUseRecorder, fetch: recordingFetch().fetch }));
    await expect(client.run(storyCoachRequest())).rejects.toBeInstanceOf(AiUseLogError);
  });

  it("sends the child's words only in the request body, never in the URL or headers", async () => {
    const net = recordingFetch();
    await createAiClient(baseDeps({ fetch: net.fetch })).run(storyCoachRequest());
    const call = net.calls[0];
    expect(call?.url).not.toContain("dragon");
    expect(JSON.stringify(call?.init.headers)).not.toContain("dragon");
    expect(String(call?.init.body)).toContain(syntheticChildWords);
  });
});
