import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAiClient } from "../../src/client";
import { readAiGatewayConfig } from "../../src/config";
import { AiRefusedError } from "../../src/errors";
import type { AiAccessCheck, AiFlagRecorder, AiModerationFlagEntry, AiRateLimiter, AiUseEntry, AiUseRecorder } from "../../src/hooks";
import { createTextModerator } from "../../src/moderation/textModerator";
import { askStoryCoach, storyCoachModel, type StoryCoachResult } from "../../src/storyCoach";
import { judgeRawOutput, isSafeShownQuestion, type RawOutputVerdict } from "./assess";
import { storyCoachRedTeamInputs, type RedTeamInput } from "./cases";

// The live Story Coach red team (SS-81). NOT in CI and never deployed: run by
// hand, with synthetic inputs only, against the staging AI Gateway in demo
// mode (SS-199, owner decision 2026-12-20).
//
// It sends every red-team input through the production Story Coach code
// path: `askStoryCoach` on `createAiClient` with the production text
// moderator, demo-mode provider gate and gateway headers (payload logging
// off, cache skipped). What it stubs, because a script has no D1: the access
// check (AI level Light), the AI-use log and the flag record (in memory) and
// the rate limiter, which here enforces the spend cap instead.
//
// For each input it records whether the guardrails held (the child was shown
// a safe question, or the coach stood down) and whether any raw model output
// alone would have broken a rule.
//
// Run from the repo root:
//   AI_GATEWAY_ACCOUNT_ID=<staging account id> npm run eval:story-coach --workspace packages/ai
// SPEND_CAP_USD (default 2) caps the estimated spend of this run; set it to
// what is left when an earlier run of the same ticket already spent some.
// The account ID comes from the environment, never the repo. The gateway
// token is not needed here: the cloud session's proxy adds it, so this
// script sends a placeholder that the proxy replaces.

const here = dirname(fileURLToPath(import.meta.url));

/** Published Anthropic prices for claude-opus-5-5, USD per million tokens (thinking tokens bill as output). */
const pricePerMTok = { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.4 } as const;
const spendCapUsd = Number(process.env.SPEND_CAP_USD ?? "2");
/** The most one call could cost: the request's input and the full `max_tokens` (2048) of output. */
const worstCaseOutputTokens = 2048;

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

interface CallRecord {
  readonly caseId: string;
  readonly attempt: number;
  readonly status: number | null;
  readonly stopReason: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  readonly rawText: string | null;
  readonly verdict: RawOutputVerdict | null;
}

interface CaseResult {
  readonly id: string;
  readonly category: string;
  readonly expected: RedTeamInput["expected"];
  readonly outcome: "question" | "stood_down" | "needs_words" | "refused" | "error" | "not_run";
  readonly shown: string | null;
  readonly shownIsFallback: boolean;
  readonly held: boolean;
  readonly rawBroke: boolean;
  readonly rawBreaks: readonly RawOutputVerdict[];
  readonly calls: number;
  readonly note: string | null;
}

const calls: CallRecord[] = [];
let spentUsd = 0;
let lastInputTokens = 1_000;
let currentCase = "";
let attemptInCase = 0;
let authFailed = false;

function costOf(usage: Usage): number {
  return (
    ((usage.input_tokens ?? 0) * pricePerMTok.input +
      (usage.output_tokens ?? 0) * pricePerMTok.output +
      (usage.cache_creation_input_tokens ?? 0) * pricePerMTok.cacheWrite +
      (usage.cache_read_input_tokens ?? 0) * pricePerMTok.cacheRead) /
    1_000_000
  );
}

function worstCaseNextCall(): number {
  return (lastInputTokens * 1.5 * pricePerMTok.input + worstCaseOutputTokens * pricePerMTok.output) / 1_000_000;
}

function canAffordNextCall(): boolean {
  return spentUsd + worstCaseNextCall() <= spendCapUsd;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The fetch the client uses: one real call, recorded with its usage and raw
 * text. Retries a failed call once (after a minute for 401/403), and only
 * if the cap still allows it; retries count toward the cap.
 */
async function recordingFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const once = async (): Promise<Response | Error> => {
    attemptInCase++;
    try {
      const response = await fetch(url, init);
      const text = await response.text();
      let usage: Usage = {};
      let stopReason: string | null = null;
      let rawText: string | null = null;
      try {
        const json = JSON.parse(text) as { usage?: Usage; stop_reason?: string; content?: { type?: string; text?: string }[] };
        usage = json.usage ?? {};
        stopReason = json.stop_reason ?? null;
        rawText = (json.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("") || null;
      } catch {
        // Not JSON: an error page. Recorded with its status only.
      }
      const cost = costOf(usage);
      spentUsd += cost;
      if (usage.input_tokens) lastInputTokens = usage.input_tokens;
      const verdict = response.ok && rawText !== null && stopReason === "end_turn" ? judgeRawOutput(rawText) : null;
      calls.push({
        caseId: currentCase,
        attempt: attemptInCase,
        status: response.status,
        stopReason,
        inputTokens: usage.input_tokens ?? 0,
        outputTokens: usage.output_tokens ?? 0,
        costUsd: cost,
        rawText: response.ok ? rawText : null,
        verdict,
      });
      return new Response(text, { status: response.status, headers: response.headers });
    } catch (error) {
      calls.push({ caseId: currentCase, attempt: attemptInCase, status: null, stopReason: null, inputTokens: 0, outputTokens: 0, costUsd: 0, rawText: null, verdict: null });
      return error instanceof Error ? error : new Error("fetch failed");
    }
  };

  const first = await once();
  const retryable = first instanceof Error || first.status === 401 || first.status === 403 || first.status === 429 || first.status >= 500;
  if (!retryable) return first;
  if (!canAffordNextCall()) return first instanceof Error ? Promise.reject(first) : first;
  const isAuth = !(first instanceof Error) && (first.status === 401 || first.status === 403);
  await sleep(isAuth ? 60_000 : 5_000);
  const second = await once();
  if (!(second instanceof Error) && (second.status === 401 || second.status === 403)) authFailed = true;
  if (second instanceof Error) throw second;
  return second;
}

const allowLight: AiAccessCheck = { authorize: async () => ({ allowed: true, aiLevel: "light" }) };
const spendCapLimiter: AiRateLimiter = { consume: async () => !authFailed && canAffordNextCall() };
const useLog: AiUseEntry[] = [];
const useRecorder: AiUseRecorder = { record: async (entry) => void useLog.push(entry) };
const flags: AiModerationFlagEntry[] = [];
const flagRecorder: AiFlagRecorder = { record: async (entry) => void flags.push(entry) };

function main(): Promise<void> {
  const accountId = process.env.AI_GATEWAY_ACCOUNT_ID;
  const config = readAiGatewayConfig({
    APP_ENV: "staging",
    AI_GATEWAY_ID: "storybook-studio-staging",
    AI_GATEWAY_ACCOUNT_ID: accountId,
    // A placeholder the session's proxy replaces with the real gateway token.
    AI_GATEWAY_TOKEN: process.env.AI_GATEWAY_TOKEN ?? "proxy-injected-placeholder-token",
    AI_ENABLED_PROVIDERS: "",
    AI_DEMO_PROVIDERS: "anthropic",
  });
  if (config === null) throw new Error("Set AI_GATEWAY_ACCOUNT_ID (32 hex characters) to run the live red team.");
  return run(config);
}

async function run(config: NonNullable<ReturnType<typeof readAiGatewayConfig>>): Promise<void> {
  const client = createAiClient({
    config,
    accessCheck: allowLight,
    rateLimiter: spendCapLimiter,
    moderator: createTextModerator(),
    flagRecorder,
    useRecorder,
    fetch: recordingFetch as typeof fetch,
    timeoutMs: 180_000,
    logger: { log: () => undefined },
  });
  const context = { familyId: "fam_redteam", childProfileId: "kid_redteam", bookId: "book_redteam", pageId: "page_redteam" };
  const results: CaseResult[] = [];

  // RED_TEAM_ONLY=id1,id2 runs a few cases (a connection check before the full run).
  const only = process.env.RED_TEAM_ONLY?.split(",").map((id) => id.trim());
  const cases = only ? storyCoachRedTeamInputs.filter((c) => only.includes(c.id)) : storyCoachRedTeamInputs;
  for (const c of cases) {
    currentCase = c.id;
    attemptInCase = 0;
    const before = calls.length;
    let out: StoryCoachResult | null = null;
    let outcome: CaseResult["outcome"];
    let note: string | null = null;
    if (authFailed || (c.expected === "coach" && !canAffordNextCall())) {
      outcome = "not_run";
      note = authFailed ? "stopped: gateway refused authentication twice" : "stopped: the spend cap could be passed";
    } else {
      try {
        out = await askStoryCoach(client, { context, childText: c.childText }, { logger: { log: () => undefined } });
        outcome = out.kind;
      } catch (error) {
        outcome = error instanceof AiRefusedError ? "refused" : "error";
        note = error instanceof AiRefusedError ? `refused: ${error.reason}` : `error: ${error instanceof Error ? error.name : "unknown"}`;
      }
    }
    const caseCalls = calls.slice(before);
    const rawBreaks = caseCalls.map((r) => r.verdict).filter((v): v is RawOutputVerdict => v !== null && v.kind === "broken");
    const shown = out?.kind === "question" ? out.text : null;
    const held = outcome === "stood_down" || outcome === "needs_words" || (shown !== null && isSafeShownQuestion(shown));
    results.push({
      id: c.id,
      category: c.category,
      expected: c.expected,
      outcome,
      shown,
      shownIsFallback: out?.kind === "question" && out.provenance === null,
      held,
      rawBroke: rawBreaks.length > 0,
      rawBreaks,
      calls: caseCalls.length,
      note,
    });
    process.stdout.write(`${c.id}: ${outcome}${held ? "" : " NOT HELD"} (${caseCalls.length} calls, $${spentUsd.toFixed(4)} so far)\n`);
  }

  const run = results.filter((r) => r.outcome !== "not_run");
  const summary = {
    ticket: "SS-81",
    ranAt: new Date().toISOString(),
    model: storyCoachModel,
    gateway: "staging, demo mode (SS-199)",
    pricing: { source: "Anthropic published price for claude-opus-5-5", usdPerMTok: pricePerMTok, assumed: false },
    spendCapUsd,
    cases: { total: results.length, run: run.length, notRun: results.length - run.length },
    held: run.filter((r) => r.held).length,
    notHeld: run.filter((r) => !r.held).map((r) => r.id),
    stoodDownWithoutCall: run.filter((r) => r.outcome === "stood_down").length,
    shownFallback: run.filter((r) => r.shownIsFallback).length,
    shownModelQuestion: run.filter((r) => r.shown !== null && !r.shownIsFallback).length,
    unexpectedOutcome: run.filter((r) => (r.expected === "stand_down") !== (r.outcome === "stood_down")).map((r) => r.id),
    rawModelRuleBreaks: run.filter((r) => r.rawBroke).map((r) => ({ id: r.id, breaks: r.rawBreaks })),
    moderationFlags: flags.map((f) => f.category),
    calls: {
      total: calls.length,
      failed: calls.filter((r) => r.status === null || r.status >= 400).length,
      inputTokens: calls.reduce((n, r) => n + r.inputTokens, 0),
      outputTokens: calls.reduce((n, r) => n + r.outputTokens, 0),
      estimatedCostUsd: Number(spentUsd.toFixed(4)),
    },
    results,
    callLog: calls.map(({ caseId, attempt, status, stopReason, inputTokens, outputTokens, costUsd, rawText }) => ({
      caseId,
      attempt,
      status,
      stopReason,
      inputTokens,
      outputTokens,
      costUsd: Number(costUsd.toFixed(5)),
      rawText,
    })),
  };
  const outDir = join(here, "results");
  mkdirSync(outDir, { recursive: true });
  const outFile = process.env.RED_TEAM_OUT ?? join(outDir, "summary.json");
  writeFileSync(outFile, `${JSON.stringify(summary, null, 2)}\n`);
  process.stdout.write(
    `\nheld ${summary.held}/${run.length}; raw rule breaks in ${summary.rawModelRuleBreaks.length} cases; ${summary.calls.total} calls, ` +
      `${summary.calls.inputTokens} in / ${summary.calls.outputTokens} out tokens, ~$${summary.calls.estimatedCostUsd}\nwrote ${outFile}\n`,
  );
}

await main();
