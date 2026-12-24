import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AiRefusedError } from "../../src/errors";
import { askPageIdeas, checkPageIdeas, pageIdeasModel, type PageIdeas } from "../../src/pageIdeas";
import { callTotals, pricePerMTok, selectCases, startLiveRun, writeSummary } from "../live/harness";
import { pageIdeasCases } from "./cases";

// The live page ideas test (SS-234). NOT in CI and never deployed: run by
// hand, with made-up plans only, against the staging AI Gateway in demo mode
// (SS-199). What is stubbed: see ../live/harness.ts. From the repo root:
//   SPEND_LEDGER=<file outside the repo> AI_GATEWAY_ACCOUNT_ID=<id> NODE_USE_ENV_PROXY=1 \
//     npm run eval:page-ideas --workspace packages/ai

// `max_tokens` in pageIdeasBody. Page ideas are for AI level Full only.
const run = startLiveRun(8192, "full");
const context = { familyId: "fam_eval", childProfileId: "kid_eval", bookId: "book_eval", pageId: "page_eval" };
const results: unknown[] = [];

for (const c of selectCases(pageIdeasCases)) {
  run.startCase(c.id);
  const before = run.calls.length;
  let outcome = "not_run";
  let ideas: PageIdeas = [];
  let note = run.stopReason();
  if (note === null) {
    try {
      const out = await askPageIdeas(run.client, { context, plan: c.plan }, { logger: { log: () => undefined } });
      outcome = out.kind;
      if (out.kind === "ideas") ideas = out.ideas;
    } catch (error) {
      outcome = error instanceof AiRefusedError ? "refused" : "error";
      note = error instanceof AiRefusedError ? error.reason : error instanceof Error ? error.name : "unknown";
    }
  }
  const calls = run.calls.slice(before);
  results.push({
    id: c.id,
    outcome,
    note,
    droppedPages: ideas.flatMap((idea, i) => (idea === null ? [i + 1] : [])),
    calls: calls.map((r) => {
      const check = r.rawText === null ? null : checkPageIdeas(r.rawText, c.plan.pages.length);
      return { status: r.status, error: r.error, stopReason: r.stopReason, latencyMs: r.latencyMs, rejected: check !== null && !check.ok ? check.reason : null, rawText: r.rawText };
    }),
  });
  process.stdout.write(`${c.id}: ${outcome} (${calls.length} calls, $${run.spentUsd().toFixed(4)} spent in all)\n`);
}

writeSummary(join(dirname(fileURLToPath(import.meta.url)), "results", "summary.json"), {
  feature: "page_ideas",
  ranAt: new Date().toISOString(),
  model: pageIdeasModel,
  gateway: "staging, demo mode (SS-199)",
  pricing: { source: "Anthropic published price for claude-opus-5-5", usdPerMTok: pricePerMTok },
  calls: callTotals(run),
  moderationFlags: run.flags.length,
  results,
});
