import { retentionPeriods } from "@storybook-studio/policy";
import { describe, expect, it } from "vitest";
import { AiGatewayLogsDeleteError, AiGatewayLogsNotConfiguredError, aiGatewayLogDeleteLimit, aiGatewayLogsConfig, aiGatewayLogsDeleteUrl } from "../src/ai-gateway-logs";
import { aiGatewayLogsCutoff, aiGatewayLogsRule, handleAiGatewayLogsCron } from "../src/handlers/ai-gateway-logs-cron";
import { hourlyCron } from "../src/queues";
import { cronTaskHandlers } from "../src/scheduled";
import type { Env } from "../src/runtime";
import { env as baseEnv, memoryLogger } from "./helpers";

// SS-168: the nightly deletion of AI Gateway request logs older than 30 days.
// Synthetic account ID, gateway and token only; the real API is never called.

const accountId = "0123456789abcdef0123456789abcdef";
const token = "synthetic-ai-gateway-logs-token-value";
const scheduledTime = Date.UTC(2026, 11, 15, 10, 17);
const event = { cron: hourlyCron, scheduledTime };

function configured(overrides: Partial<Env> = {}): Env & { points: unknown[] } {
  const points: unknown[] = [];
  return {
    ...baseEnv(),
    APP_ENV: "staging",
    CF_ACCOUNT_ID: accountId,
    AI_GATEWAY_ID: "storybook-studio-staging",
    AI_GATEWAY_LOGS_TOKEN: token,
    RETENTION_METRICS: { writeDataPoint: (p: unknown) => void points.push(p) },
    points,
    ...overrides,
  };
}

interface Call {
  readonly url: URL;
  readonly init: RequestInit | undefined;
}

/** A fetch that records each call and answers with `respond`. A body read is recorded too. */
function fakeFetch(respond: () => Response): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fn = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    calls.push({ url: new URL(String(input)), init });
    return respond();
  };
  return { fetch: fn as typeof fetch, calls };
}

const ok = () => Response.json({ success: true });

describe("the cutoff (SS-168)", () => {
  it("is exactly the posted period (30 days) before the scheduled time", () => {
    expect(retentionPeriods.aiGatewayLogDays).toBe(30);
    expect(aiGatewayLogsCutoff(scheduledTime).toISOString()).toBe("2026-11-15T10:17:00.000Z");
    expect(scheduledTime - aiGatewayLogsCutoff(scheduledTime).getTime()).toBe(30 * 86_400_000);
  });
});

describe("the request", () => {
  it("is one DELETE of the environment's gateway logs, filtered to created_at before the cutoff", async () => {
    const f = fakeFetch(ok);
    await handleAiGatewayLogsCron(event, configured(), memoryLogger(), { fetch: f.fetch });
    expect(f.calls).toHaveLength(1);
    const call = f.calls[0];
    if (call === undefined) throw new Error("no call");
    expect(call.init?.method).toBe("DELETE");
    expect(call.url.origin + call.url.pathname).toBe(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai-gateway/gateways/storybook-studio-staging/logs`);
    expect(Object.fromEntries(call.url.searchParams)).toEqual({
      "filters[0][key]": "created_at",
      "filters[0][operator]": "lt",
      "filters[0][value][0]": "2026-11-15T10:17:00.000Z",
      limit: String(aiGatewayLogDeleteLimit),
    });
    expect(new Headers(call.init?.headers).get("authorization")).toBe(`Bearer ${token}`);
    // No body: the request carries only the filter.
    expect(call.init?.body).toBeUndefined();
  });

  it("deletes up to the gateway's whole cap in one call", () => {
    expect(aiGatewayLogDeleteLimit).toBe(10_000);
  });

  it("can't be pointed at another path by a malformed gateway or account ID", () => {
    expect(() => aiGatewayLogsConfig({ CF_ACCOUNT_ID: accountId, AI_GATEWAY_ID: "../workers/scripts", AI_GATEWAY_LOGS_TOKEN: token })).toThrow(AiGatewayLogsNotConfiguredError);
    expect(() => aiGatewayLogsConfig({ CF_ACCOUNT_ID: "abc/../x", AI_GATEWAY_ID: "storybook-studio-dev", AI_GATEWAY_LOGS_TOKEN: token })).toThrow(AiGatewayLogsNotConfiguredError);
    expect(aiGatewayLogsDeleteUrl({ accountId, gatewayId: "storybook-studio-dev" }, new Date(0))).toMatch(/\/gateways\/storybook-studio-dev\/logs\?/);
  });
});

describe("success", () => {
  it("logs the gateway and cutoff, and records a completed retention metric", async () => {
    const log = memoryLogger();
    const e = configured();
    await handleAiGatewayLogsCron(event, e, log, { fetch: fakeFetch(ok).fetch });
    expect(log.entries).toEqual([
      { level: "info", event: "retention.ai_gateway_logs.completed", fields: { gateway: "storybook-studio-staging", cutoff: "2026-11-15T10:17:00.000Z", scheduledTime: "2026-12-15T10:17:00.000Z" } },
    ]);
    expect(e.points).toEqual([{ indexes: [aiGatewayLogsRule], blobs: ["retention.rule", "staging", aiGatewayLogsRule, "completed"], doubles: [0, 0, 0, 0] }]);
  });

  it("is what the hourly trigger runs for the ai-gateway-logs task", () => {
    expect(typeof cronTaskHandlers["ai-gateway-logs"]).toBe("function");
  });
});

describe("fails loudly (SS-168)", () => {
  const missingCases: readonly (readonly [string, Partial<Env>])[] = [
    ["AI_GATEWAY_LOGS_TOKEN", { AI_GATEWAY_LOGS_TOKEN: undefined }],
    ["AI_GATEWAY_LOGS_TOKEN", { AI_GATEWAY_LOGS_TOKEN: "   " }],
    ["CF_ACCOUNT_ID", { CF_ACCOUNT_ID: undefined }],
    ["AI_GATEWAY_ID", { AI_GATEWAY_ID: undefined }],
  ];

  it.each(missingCases)("when %s is missing: error log with alert, failed metric, no API call, rethrown", async (name, overrides) => {
    const log = memoryLogger();
    const e = configured(overrides);
    const f = fakeFetch(ok);
    await expect(handleAiGatewayLogsCron(event, e, log, { fetch: f.fetch })).rejects.toBeInstanceOf(AiGatewayLogsNotConfiguredError);
    expect(f.calls).toEqual([]);
    expect(log.entries).toEqual([{ level: "error", event: "retention.ai_gateway_logs.failed", fields: { error: "AiGatewayLogsNotConfiguredError", missing: name, alert: true } }]);
    expect(e.points).toEqual([{ indexes: [aiGatewayLogsRule], blobs: ["retention.rule", "staging", aiGatewayLogsRule, "failed"], doubles: [0, 0, 0, 0] }]);
  });

  it.each([401, 403, 404, 429, 500])("when the API answers HTTP %i", async (status) => {
    const log = memoryLogger();
    const e = configured();
    const run = handleAiGatewayLogsCron(event, e, log, { fetch: fakeFetch(() => Response.json({ success: false, errors: [{ message: "synthetic" }] }, { status })).fetch });
    await expect(run).rejects.toBeInstanceOf(AiGatewayLogsDeleteError);
    expect(log.entries).toEqual([{ level: "error", event: "retention.ai_gateway_logs.failed", fields: { error: "AiGatewayLogsDeleteError", status, alert: true } }]);
    expect(e.points).toEqual([{ indexes: [aiGatewayLogsRule], blobs: ["retention.rule", "staging", aiGatewayLogsRule, "failed"], doubles: [0, 0, 0, 0] }]);
  });

  it("when a 200 doesn't report success, or isn't JSON", async () => {
    for (const respond of [() => Response.json({ success: false }), () => Response.json({}), () => new Response("not json", { status: 200 })]) {
      const log = memoryLogger();
      await expect(handleAiGatewayLogsCron(event, configured(), log, { fetch: fakeFetch(respond).fetch })).rejects.toBeInstanceOf(AiGatewayLogsDeleteError);
      expect(log.entries[0]).toMatchObject({ level: "error", event: "retention.ai_gateway_logs.failed", fields: { error: "AiGatewayLogsDeleteError", status: 200, alert: true } });
    }
  });

  it("when the network call throws", async () => {
    const log = memoryLogger();
    const failing = (async () => Promise.reject(new TypeError("synthetic network failure"))) as typeof fetch;
    await expect(handleAiGatewayLogsCron(event, configured(), log, { fetch: failing })).rejects.toBeInstanceOf(TypeError);
    expect(log.entries).toEqual([{ level: "error", event: "retention.ai_gateway_logs.failed", fields: { error: "TypeError", alert: true } }]);
  });
});

describe("no log content is read or logged (SS-168)", () => {
  it("never logs the token, the response body or an error message", async () => {
    const secretish = "prompt-like-log-content-that-must-not-appear";
    const log = memoryLogger();
    const responses = [
      () => Response.json({ success: true, result: [{ request: secretish, response: secretish }] }),
      () => Response.json({ success: false, errors: [{ message: secretish }] }, { status: 400 }),
    ];
    for (const respond of responses) {
      await handleAiGatewayLogsCron(event, configured(), log, { fetch: fakeFetch(respond).fetch }).catch(() => undefined);
    }
    const written = JSON.stringify(log.entries);
    expect(written).not.toContain(secretish);
    expect(written).not.toContain(token);
  });

  it("never lists or reads log entries: the only call is the DELETE", async () => {
    const f = fakeFetch(ok);
    await handleAiGatewayLogsCron(event, configured(), memoryLogger(), { fetch: f.fetch });
    expect(f.calls.map((c) => c.init?.method)).toEqual(["DELETE"]);
  });

  it("the errors carry no response text", () => {
    expect(new AiGatewayLogsDeleteError(500).message).toBe("AI Gateway log deletion failed (HTTP 500)");
    expect(new AiGatewayLogsNotConfiguredError(["AI_GATEWAY_LOGS_TOKEN"]).message).not.toContain(token);
  });
});
