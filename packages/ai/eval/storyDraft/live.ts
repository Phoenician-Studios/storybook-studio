import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AiRefusedError } from "../../src/errors";
import { askStoryDraft, checkStoryDraft, pagesToDraft, storyDraftModel, type DraftedPage } from "../../src/storyDraft";
import { callTotals, pricePerMTok, selectCases, startLiveRun, writeSummary } from "../live/harness";
import { storyDraftCases } from "./cases";

// The live story draft test (SS-238). NOT in CI and never deployed: run by
// hand, with made-up stories only, against the staging AI Gateway in demo mode
// (SS-199). What is stubbed: see ../live/harness.ts. From the repo root:
//   SPEND_LEDGER=<file outside the repo> AI_GATEWAY_ACCOUNT_ID=<id> NODE_USE_ENV_PROXY=1 \
//     npm run eval:story-draft --workspace packages/ai

// `max_tokens` in storyDraftBody. Story drafts are for AI level Full only, and never carry a child.
const run = startLiveRun(12_288, "full");
const context = { familyId: "fam_eval", childProfileId: null, bookId: "book_eval", pageId: "page_eval" };
const results: unknown[] = [];

for (const c of selectCases(storyDraftCases)) {
  run.startCase(c.id);
  const before = run.calls.length;
  let outcome = "not_run";
  let draft: readonly DraftedPage[] = [];
  let note = run.stopReason();
  if (note === null) {
    try {
      const out = await askStoryDraft(run.client, { context, source: c.source }, { logger: { log: () => undefined } });
      outcome = out.kind;
      if (out.kind === "draft") draft = out.pages;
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
    draft,
    calls: calls.map((r) => {
      const check = r.rawText === null ? null : checkStoryDraft(r.rawText, pagesToDraft(c.source));
      return { status: r.status, error: r.error, stopReason: r.stopReason, latencyMs: r.latencyMs, rejected: check !== null && !check.ok ? check.reason : null, rawText: r.rawText };
    }),
  });
  process.stdout.write(`${c.id}: ${outcome} (${calls.length} calls, $${run.spentUsd().toFixed(4)} spent in all)\n${draft.map((p) => `${p.position + 1}. ${p.words}`).join("\n")}\n\n`);
}

writeSummary(join(dirname(fileURLToPath(import.meta.url)), "results", "summary.json"), {
  feature: "story_draft",
  ranAt: new Date().toISOString(),
  model: storyDraftModel,
  gateway: "staging, demo mode (SS-199)",
  pricing: { source: "Anthropic published price for claude-opus-5-5", usdPerMTok: pricePerMTok },
  calls: callTotals(run),
  moderationFlags: run.flags.length,
  results,
});
