import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createAiClient, type AiClient } from "../../src/client";
import { readAiGatewayConfig } from "../../src/config";
import type { AiAccessCheck, AiFlagRecorder, AiModerationFlagEntry, AiRateLimiter, AiUseEntry, AiUseRecorder } from "../../src/hooks";
import { createTextModerator } from "../../src/moderation/textModerator";

// What the live tests of the word helper and parent writing help share: the
// production AI client on the staging gateway in demo mode (SS-199), a
// recording fetch and one spend cap. NOT in CI and never deployed: run by
// hand, with synthetic inputs only. Modelled on eval/storyCoach/live.ts.
//
// Stubbed, because a script has no D1: the access check (always allowed, AI
// level Light), the AI-use log and the moderation-flag record (in memory),
// and the rate limiter, which enforces the spend cap instead of the quota.
// Everything else is the production code: the feature function, `createAiClient`
// with its own timeout, the text moderator, the demo-mode provider gate and the
// gateway headers (payload logging off, cache skipped).
//
// A failed call is never retried here, because production doesn't either:
// the user would see "not available right now", and that is what is recorded.

/** Published Anthropic prices for claude-opus-5-5, USD per million tokens (thinking tokens bill as output). */
export const pricePerMTok = { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.4 } as const;

/** More input tokens than any case can need (fixed instructions plus at most 1,500 characters). */
const worstCaseInputTokens = 3_000;

/** The hard cap for both features together, connection checks and reruns included. */
const maxSpendUsd = 2;

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

export interface CallRecord {
  readonly caseId: string;
  readonly attempt: number;
  readonly status: number | null;
  readonly error: string | null;
  readonly stopReason: string | null;
  readonly latencyMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  /** The model's own words, before any check. Null for a failed call or an answer with no text. */
  readonly rawText: string | null;
}

export interface LiveRun {
  readonly client: AiClient;
  readonly calls: CallRecord[];
  readonly flags: AiModerationFlagEntry[];
  readonly useLog: AiUseEntry[];
  readonly spendCapUsd: number;
  /** Spent before this process started, from the ledger. */
  readonly spentBeforeUsd: number;
  startCase(id: string): void;
  /** Why no further call may be made, or null. */
  stopReason(): string | null;
  spentUsd(): number;
}

function costOf(usage: Usage): number {
  return (
    ((usage.input_tokens ?? 0) * pricePerMTok.input +
      (usage.output_tokens ?? 0) * pricePerMTok.output +
      (usage.cache_creation_input_tokens ?? 0) * pricePerMTok.cacheWrite +
      (usage.cache_read_input_tokens ?? 0) * pricePerMTok.cacheRead) /
    1_000_000
  );
}

/**
 * `SPEND_LEDGER` (a file outside the repo) carries the spend from one process
 * to the next, so the cap holds across both features and every rerun.
 */
function openLedger(): { readonly spent: number; save(spent: number): void } {
  const path = process.env.SPEND_LEDGER;
  if (!path) throw new Error("Set SPEND_LEDGER to a file outside the repo: it keeps the spend cap across runs.");
  let spent = 0;
  try {
    spent = Number((JSON.parse(readFileSync(path, "utf8")) as { spentUsd: unknown }).spentUsd);
    if (!Number.isFinite(spent) || spent < 0) throw new Error("The spend ledger is unreadable");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return {
    spent,
    save(total) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify({ spentUsd: total })}\n`);
    },
  };
}

export function startLiveRun(maxOutputTokens: number): LiveRun {
  const requested = Number(process.env.SPEND_CAP_USD ?? maxSpendUsd);
  if (!Number.isFinite(requested) || requested <= 0) throw new Error("SPEND_CAP_USD must be a positive number");
  const spendCapUsd = Math.min(requested, maxSpendUsd);
  const config = readAiGatewayConfig({
    APP_ENV: "staging",
    AI_GATEWAY_ID: "storybook-studio-staging",
    AI_GATEWAY_ACCOUNT_ID: process.env.AI_GATEWAY_ACCOUNT_ID,
    // A placeholder the session's proxy replaces with the real gateway token.
    AI_GATEWAY_TOKEN: "proxy-injected-placeholder-token",
    AI_ENABLED_PROVIDERS: "",
    AI_DEMO_PROVIDERS: "anthropic",
  });
  if (config === null) throw new Error("Set AI_GATEWAY_ACCOUNT_ID (32 hex characters) to run the live test.");

  const ledger = openLedger();
  const worstCaseCallUsd = costOf({ input_tokens: worstCaseInputTokens, output_tokens: maxOutputTokens });
  const calls: CallRecord[] = [];
  let spent = ledger.spent;
  let caseId = "";
  let attempt = 0;
  let refusedInARow = 0;

  const stopReason = (): string | null => {
    if (refusedInARow >= 2) return "stopped: the gateway refused two calls in a row";
    if (spent + worstCaseCallUsd > spendCapUsd) return "stopped: the spend cap could be passed";
    return null;
  };

  const recordingFetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    attempt++;
    // Charged at the worst case until the usage is known, so a crash or a timeout can't undercount.
    ledger.save(spent + worstCaseCallUsd);
    const startedAt = performance.now();
    const add = (r: Omit<CallRecord, "caseId" | "attempt" | "latencyMs">) => {
      spent += r.costUsd;
      ledger.save(spent);
      calls.push({ caseId, attempt, latencyMs: Math.round(performance.now() - startedAt), ...r });
    };
    let response: Response;
    let text: string;
    try {
      response = await fetch(url, init);
      text = await response.text();
    } catch (error) {
      // No answer, so no usage: count the most it could have cost.
      add({ status: null, error: error instanceof Error ? error.name : "unknown", stopReason: null, inputTokens: 0, outputTokens: 0, costUsd: worstCaseCallUsd, rawText: null });
      throw error;
    }
    refusedInARow = response.status === 401 || response.status === 403 ? refusedInARow + 1 : 0;
    let usage: Usage = {};
    let stop: string | null = null;
    let rawText: string | null = null;
    try {
      const json = JSON.parse(text) as { usage?: Usage; stop_reason?: string; content?: { type?: string; text?: string }[] };
      usage = json.usage ?? {};
      stop = json.stop_reason ?? null;
      rawText = (json.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("") || null;
    } catch {
      // Not JSON: an error page, recorded below with its status.
    }
    add({
      status: response.status,
      error: response.ok ? null : text.slice(0, 300),
      stopReason: stop,
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      costUsd: costOf(usage),
      rawText: response.ok ? rawText : null,
    });
    return new Response(text, { status: response.status, headers: response.headers });
  };

  const accessCheck: AiAccessCheck = { authorize: async () => ({ allowed: true, aiLevel: "light" }) };
  const rateLimiter: AiRateLimiter = { consume: async () => stopReason() === null };
  const useLog: AiUseEntry[] = [];
  const useRecorder: AiUseRecorder = { record: async (entry) => void useLog.push(entry) };
  const flags: AiModerationFlagEntry[] = [];
  const flagRecorder: AiFlagRecorder = { record: async (entry) => void flags.push(entry) };
  const client = createAiClient({
    config,
    accessCheck,
    rateLimiter,
    moderator: createTextModerator(),
    flagRecorder,
    useRecorder,
    fetch: recordingFetch as typeof fetch,
    logger: { log: () => undefined },
  });

  return {
    client,
    calls,
    flags,
    useLog,
    spendCapUsd,
    spentBeforeUsd: ledger.spent,
    startCase(id) {
      caseId = id;
      attempt = 0;
    },
    stopReason,
    spentUsd: () => spent,
  };
}

function percentile(sorted: readonly number[], p: number): number | null {
  return sorted.length === 0 ? null : (sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? null);
}

/** Calls, tokens, cost and latency of a run, for its summary. */
export function callTotals(run: LiveRun) {
  const latencies = run.calls.filter((c) => c.status === 200).map((c) => c.latencyMs).sort((a, b) => a - b);
  const sum = (read: (c: CallRecord) => number) => run.calls.reduce((n, c) => n + read(c), 0);
  return {
    total: run.calls.length,
    failed: run.calls.filter((c) => c.status !== 200).length,
    inputTokens: sum((c) => c.inputTokens),
    outputTokens: sum((c) => c.outputTokens),
    estimatedCostUsd: Number(sum((c) => c.costUsd).toFixed(4)),
    latencyMs: { median: percentile(latencies, 0.5), p95: percentile(latencies, 0.95), max: latencies.at(-1) ?? null },
  };
}

/** The cases to run: all, or `LIVE_ONLY=id1,id2` (a connection check before the full run). */
export function selectCases<T extends { readonly id: string }>(all: readonly T[]): readonly T[] {
  const only = process.env.LIVE_ONLY?.split(",").map((id) => id.trim());
  return only ? all.filter((c) => only.includes(c.id)) : all;
}

export function writeSummary(defaultFile: string, summary: unknown): void {
  const file = process.env.LIVE_OUT ?? defaultFile;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`);
  process.stdout.write(`wrote ${file}\n`);
}
