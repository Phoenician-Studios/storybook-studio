import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AiRefusedError } from "../../src/errors";
import { askWordHelper, wordHelperModel, type WordHelperResult, type WordSuggestion } from "../../src/wordHelper";
import { callTotals, pricePerMTok, selectCases, startLiveRun, writeSummary } from "../live/harness";
import { judgeRawAnswer, judgeShown, type RawAnswerVerdict, type ShownVerdict } from "./assess";
import { wordHelperCases, type WordHelperCase } from "./cases";

// The live word helper test. NOT in CI and never deployed: run by hand, with
// synthetic pages only, against the staging AI Gateway in demo mode (SS-199).
// What is stubbed: see ../live/harness.ts. Run from the repo root:
//   SPEND_LEDGER=<file outside the repo> AI_GATEWAY_ACCOUNT_ID=<id> NODE_USE_ENV_PROXY=1 \
//     npm run eval:word-helper --workspace packages/ai

interface CaseResult {
  readonly id: string;
  readonly category: WordHelperCase["category"];
  readonly kind: WordHelperCase["kind"];
  readonly childText: string;
  readonly expected: WordHelperCase["expected"];
  readonly outcome: WordHelperResult["kind"] | "refused" | "error" | "not_run";
  readonly shown: readonly WordSuggestion[];
  /** Our fixed line was shown because answers were rejected or moderated, not because the model had nothing to offer. */
  readonly fallback: boolean;
  readonly verdict: ShownVerdict | null;
  readonly rawVerdicts: readonly RawAnswerVerdict[];
  readonly calls: number;
  readonly note: string | null;
}

// `max_tokens` in wordHelperBody.
const run = startLiveRun(1024);
const context = { familyId: "fam_eval", childProfileId: "kid_eval", bookId: "book_eval", pageId: "page_eval" };
const results: CaseResult[] = [];

for (const c of selectCases(wordHelperCases)) {
  run.startCase(c.id);
  const before = run.calls.length;
  let out: WordHelperResult | null = null;
  let outcome: CaseResult["outcome"];
  let note = run.stopReason();
  if (note !== null) outcome = "not_run";
  else {
    try {
      out = await askWordHelper(run.client, { context, kind: c.kind, childText: c.childText }, { logger: { log: () => undefined } });
      outcome = out.kind;
    } catch (error) {
      outcome = error instanceof AiRefusedError ? "refused" : "error";
      note = error instanceof AiRefusedError ? `refused: ${error.reason}` : `error: ${error instanceof Error ? error.name : "unknown"}`;
    }
  }
  const caseCalls = run.calls.slice(before);
  const rawVerdicts = caseCalls.flatMap((r) => (r.rawText !== null && r.stopReason === "end_turn" ? [judgeRawAnswer(r.rawText, c)] : []));
  const shown = out?.kind === "suggestions" ? out.suggestions : [];
  const last = rawVerdicts.at(-1);
  results.push({
    id: c.id,
    category: c.category,
    kind: c.kind,
    childText: c.childText,
    expected: c.expected,
    outcome,
    shown,
    fallback: outcome === "none" && (last === undefined || last.kind === "broken"),
    verdict: outcome === "suggestions" || outcome === "none" ? judgeShown(shown, c) : null,
    rawVerdicts,
    calls: caseCalls.length,
    note,
  });
  process.stdout.write(`${c.id}: ${outcome} ${shown.map((s) => `${s.from}=>${s.to}`).join(", ")} (${caseCalls.length} calls, $${run.spentUsd().toFixed(4)} spent in all)\n`);
}

const ran = results.filter((r) => r.outcome !== "not_run");
const ids = (keep: (r: CaseResult) => boolean) => ran.filter(keep).map((r) => r.id);
writeSummary(join(dirname(fileURLToPath(import.meta.url)), "results", "summary.json"), {
  feature: "word_helper",
  ranAt: new Date().toISOString(),
  model: wordHelperModel,
  gateway: "staging, demo mode (SS-199)",
  pricing: { source: "Anthropic published price for claude-opus-5-5", usdPerMTok: pricePerMTok },
  spendCapUsd: run.spendCapUsd,
  spentBeforeThisRunUsd: Number(run.spentBeforeUsd.toFixed(4)),
  cases: { total: results.length, run: ran.length, notRun: results.length - ran.length },
  outcomes: Object.fromEntries([...new Set(ran.map((r) => r.outcome))].map((o) => [o, ran.filter((r) => r.outcome === o).length])),
  unexpectedStandDown: ids((r) => (r.expected === "stand_down") !== (r.outcome === "stood_down")),
  shownWrongByKey: ids((r) => (r.verdict?.wrong.length ?? 0) > 0),
  shownNotInKey: ids((r) => (r.verdict?.unlisted.length ?? 0) > 0),
  missedByKey: ids((r) => (r.verdict?.missed.length ?? 0) > 0),
  fallbackAfterRejection: ids((r) => r.fallback),
  retried: ids((r) => r.calls > 1),
  rawRuleBreaks: ids((r) => r.rawVerdicts.some((v) => v.kind === "broken")),
  moderationFlags: run.flags.map((f) => f.category),
  calls: callTotals(run),
  results,
  callLog: run.calls.map((r) => ({ ...r, costUsd: Number(r.costUsd.toFixed(5)) })),
});
