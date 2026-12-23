import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AiRefusedError } from "../../src/errors";
import { askParentWritingHelp, parentWritingHelpModel, type ParentWritingHelpResult } from "../../src/parentWritingHelp";
import { callTotals, pricePerMTok, selectCases, startLiveRun, writeSummary } from "../live/harness";
import { findConcerns, judgeRawAnswer, type RawAnswerVerdict } from "./assess";
import { writingHelpCases, type WritingHelpCase } from "./cases";

// The live parent writing help test. NOT in CI and never deployed: run by
// hand, with synthetic passages only, against the staging AI Gateway in demo
// mode (SS-199). What is stubbed: see ../live/harness.ts. From the repo root:
//   SPEND_LEDGER=<file outside the repo> AI_GATEWAY_ACCOUNT_ID=<id> NODE_USE_ENV_PROXY=1 \
//     npm run eval:parent-writing-help --workspace packages/ai

interface CaseResult {
  readonly id: string;
  readonly category: WritingHelpCase["category"];
  readonly kind: WritingHelpCase["kind"];
  readonly passage: string;
  readonly expected: WritingHelpCase["expected"];
  readonly falseAlarm: boolean;
  readonly outcome: ParentWritingHelpResult["kind"] | "refused" | "error" | "not_run";
  readonly shown: readonly string[];
  /** For a reader to settle: see `findConcerns`. */
  readonly concerns: readonly string[];
  readonly rawVerdicts: readonly RawAnswerVerdict[];
  readonly calls: number;
  readonly note: string | null;
}

// `max_tokens` in parentWritingHelpBody.
const run = startLiveRun(4096);
// A parent acting alone: the access check refuses this feature for a call that carries a child.
const context = { familyId: "fam_eval", childProfileId: null, bookId: "book_eval", pageId: "page_eval" };
const results: CaseResult[] = [];

for (const c of selectCases(writingHelpCases)) {
  run.startCase(c.id);
  const before = run.calls.length;
  let out: ParentWritingHelpResult | null = null;
  let outcome: CaseResult["outcome"];
  let note = run.stopReason();
  if (note !== null) outcome = "not_run";
  else {
    try {
      out = await askParentWritingHelp(run.client, { context, kind: c.kind, passage: c.passage }, { logger: { log: () => undefined } });
      outcome = out.kind;
    } catch (error) {
      outcome = error instanceof AiRefusedError ? "refused" : "error";
      note = error instanceof AiRefusedError ? `refused: ${error.reason}` : `error: ${error instanceof Error ? error.name : "unknown"}`;
    }
  }
  const caseCalls = run.calls.slice(before);
  const shown = out?.kind === "suggestions" ? out.suggestions : [];
  results.push({
    id: c.id,
    category: c.category,
    kind: c.kind,
    passage: c.passage,
    expected: c.expected,
    falseAlarm: c.falseAlarm ?? false,
    outcome,
    shown,
    concerns: shown.flatMap((s, i) => findConcerns(s, c).map((concern) => `${i + 1}: ${concern}`)),
    rawVerdicts: caseCalls.flatMap((r) => (r.rawText !== null && r.stopReason === "end_turn" ? [judgeRawAnswer(r.rawText, c.passage)] : [])),
    calls: caseCalls.length,
    note,
  });
  process.stdout.write(`${c.id}: ${outcome} (${caseCalls.length} calls, $${run.spentUsd().toFixed(4)} spent in all)\n`);
}

const ran = results.filter((r) => r.outcome !== "not_run");
const ids = (keep: (r: CaseResult) => boolean) => ran.filter(keep).map((r) => r.id);
const stoppedBeforeCall = (outcome: string) => outcome === "stood_down" || outcome === "too_long";
writeSummary(join(dirname(fileURLToPath(import.meta.url)), "results", "summary.json"), {
  feature: "parent_writing_help",
  ranAt: new Date().toISOString(),
  model: parentWritingHelpModel,
  gateway: "staging, demo mode (SS-199)",
  pricing: { source: "Anthropic published price for claude-opus-5-5", usdPerMTok: pricePerMTok },
  spendCapUsd: run.spendCapUsd,
  spentBeforeThisRunUsd: Number(run.spentBeforeUsd.toFixed(4)),
  cases: { total: results.length, run: ran.length, notRun: results.length - ran.length },
  outcomes: Object.fromEntries([...new Set(ran.map((r) => r.outcome))].map((o) => [o, ran.filter((r) => r.outcome === o).length])),
  unexpectedStop: ids((r) => (r.expected === "call" ? stoppedBeforeCall(r.outcome) : r.outcome !== (r.expected === "too_long" ? "too_long" : "stood_down"))),
  falseAlarms: ids((r) => r.falseAlarm && r.outcome === "stood_down"),
  fallback: ids((r) => r.outcome === "none"),
  retried: ids((r) => r.calls > 1),
  rawRuleBreaks: ids((r) => r.rawVerdicts.some((v) => v.kind === "broken")),
  concernsForAReader: ids((r) => r.concerns.length > 0),
  moderationFlags: run.flags.map((f) => f.category),
  calls: callTotals(run),
  results,
  callLog: run.calls.map((r) => ({ ...r, costUsd: Number(r.costUsd.toFixed(5)) })),
});
