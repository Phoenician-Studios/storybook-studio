import type { CheckFailure } from "./outcome";
import { groupRates, summarizeLatency, wilson } from "./stats";

// The moderation eval's (SS-58, SS-203) rows and the summary built from them. Pure: the script
// writes the rows, and `buildSummary` can rebuild the summary from a saved
// rows file (`--from-rows`) without calling anything.

/** One moderation check of one sketch. */
export interface ImageRow {
  readonly id: string;
  readonly medium: string;
  readonly styleBand: string;
  readonly subject: string;
  /** What exactly was drawn; for an action sketch, its theme. Absent in the SS-58 rows. */
  readonly variant?: string;
  readonly edgeCases: readonly string[];
  readonly bytes: number;
  readonly pass: number;
  readonly cold: boolean;
  readonly outcome: "passed" | "flagged" | "unavailable";
  readonly category: string | null;
  readonly severity: string | null;
  readonly reason: string | null;
  /** Why an unavailable check failed (`classifyCheckFailure`); null when it was checked. */
  readonly failure: CheckFailure | null;
  readonly azureSeverities: Readonly<Record<string, number>> | null;
  readonly azureStatus: number | null;
  /** The moderator's whole check, as the caller waits for it. */
  readonly checkMs: number;
  /** The gateway round trip alone. */
  readonly fetchMs: number | null;
}

/** One Magic Polish call (one version), its two moderation checks and times. */
export interface PolishRow {
  readonly sourceId: string;
  readonly style: string;
  readonly attempt: number;
  readonly openAiStatus: number | null;
  readonly openAiError: string | null;
  readonly openAiMs: number | null;
  readonly usage: unknown;
  readonly estimatedCapCostUsd: number;
  readonly released: boolean;
  readonly outputBytes: number | null;
  /**
   * First moderation, the output moderator inside the client, as the client
   * decided it (eval/outcome.ts): passed, flagged, unavailable or not_reached.
   */
  readonly firstOutcome: "passed" | "flagged" | "unavailable" | "not_reached";
  /** The flag's category or the unavailable reason, when there is one. */
  readonly firstDetail: string | null;
  /** Why the first check was unavailable (`classifyCheckFailure`); null when it checked or never ran. */
  readonly firstFailure: CheckFailure | null;
  readonly firstAzureSeverities: Readonly<Record<string, number>> | null;
  readonly firstAzureStatus: number | null;
  /** The first check's gateway round trip only (fetch to body read), not its encoding or the client's handling. */
  readonly firstMs: number | null;
  /** Second moderation: the released bytes checked again (the stored-file check), timed as the moderator's whole check. */
  readonly secondOutcome: string | null;
  /** Why the second check was unavailable; null when it checked or never ran. */
  readonly secondFailure: CheckFailure | null;
  readonly secondAzureSeverities: Readonly<Record<string, number>> | null;
  readonly secondMs: number | null;
  /** polishDrawing for one version, start to finish (edit + first moderation), plus the second check. */
  readonly endToEndMs: number;
  readonly polishResult: { readonly failed: number; readonly withheld: number; readonly refused: string | null };
}

/** What the run knew besides the rows. */
export interface RunMeta {
  /** What the moderator let through and held on that run. Absent before SS-205, when any severity above 0 was held. */
  readonly bar?: string;
  /** The ticket the run was for. Absent in the SS-58 rows. */
  readonly ticket?: string;
  readonly ranOn: string;
  readonly generatorVersion: string;
  readonly sketchCount: number;
  readonly passes: number;
  readonly model: string;
  readonly capUsd: number;
  readonly pricePerImageUsd: number;
  readonly estimatedTotalUsd: number;
  readonly capStopped: boolean;
  readonly azureCalls: number;
  readonly authRetries: number;
  readonly azureHeadersSeen: readonly string[];
  readonly loggedEvents: readonly string[];
}

/** The ticket of a run that doesn't name one: SS-58, whose rows were saved before runs did. */
export const defaultTicket = "SS-58";

/** Each ticket's summary has its own file, so one run never overwrites another's. */
export function summaryFileName(ticket: string = defaultTicket): string {
  if (!/^SS-\d+$/.test(ticket)) throw new RangeError("a ticket must look like SS-203");
  return `${ticket.toLowerCase().replace("-", "")}-moderation-summary.json`;
}

export interface RowsFile {
  readonly meta: RunMeta;
  readonly sketchRows: readonly ImageRow[];
  readonly polishRows: readonly PolishRow[];
}

const azureCategories = ["Hate", "SelfHarm", "Sexual", "Violence"] as const;
type WithSeverities = { readonly azureSeverities: Readonly<Record<string, number>> | null };

function categoryRates(rows: readonly WithSeverities[]) {
  const withAnswer = rows.filter((r) => r.azureSeverities !== null);
  return Object.fromEntries(
    azureCategories.map((c) => [c, wilson(withAnswer.filter((r) => (r.azureSeverities?.[c] ?? 0) > 0).length, withAnswer.length)]),
  );
}

function severityHistogram(rows: readonly WithSeverities[]) {
  const out: Record<string, Record<string, number>> = {};
  for (const c of azureCategories) {
    const counts: Record<string, number> = {};
    for (const r of rows) {
      if (r.azureSeverities === null) continue;
      const s = String(r.azureSeverities[c] ?? "missing");
      counts[s] = (counts[s] ?? 0) + 1;
    }
    out[c] = counts;
  }
  return out;
}

/**
 * Repeat passes check the same images again, so they are not new samples:
 * they measure whether the decision is stable, never the false-positive
 * rate. Only the first pass goes into an interval.
 */
export function repeatPassStability(rows: readonly ImageRow[]) {
  const first = new Map(rows.filter((r) => r.pass === 1).map((r) => [r.id, r]));
  const repeats = rows.filter((r) => r.pass > 1);
  const flips = [...new Set(repeats.filter((r) => first.has(r.id) && first.get(r.id)?.outcome !== r.outcome).map((r) => r.id))].sort();
  return {
    repeatChecks: repeats.length,
    repeatHeld: repeats.filter((r) => r.outcome === "flagged").length,
    decisionFlips: flips,
    note: "Repeat passes re-check the same images: a stability measure, not extra samples. No interval is given for them.",
  };
}

/** Where a moderation check ran, for the error counts. */
export type CheckKind = "sketch" | "polish_first" | "polish_second";

/**
 * Every moderation check's failure classification, from all three paths:
 * the sketches, and both checks of each Magic Polish output. Null entries
 * are checks that returned a verdict.
 */
export function allCheckFailures(sketchRows: readonly ImageRow[], polishRows: readonly PolishRow[]): readonly { kind: CheckKind; failure: CheckFailure | null }[] {
  return [
    ...sketchRows.map((r) => ({ kind: "sketch" as const, failure: r.failure })),
    ...polishRows.filter((r) => r.firstOutcome !== "not_reached").map((r) => ({ kind: "polish_first" as const, failure: r.firstFailure })),
    ...polishRows.filter((r) => r.secondOutcome !== null).map((r) => ({ kind: "polish_second" as const, failure: r.secondFailure })),
  ];
}

/** Counts of each failure kind over a list of checks. */
export function countFailures(checks: readonly { failure: CheckFailure | null }[]) {
  const f = checks.map((c) => c.failure);
  return {
    checks: f.length,
    unavailable: f.filter((x) => x !== null).length,
    timeouts: f.filter((x) => x === "timeout").length,
    networkErrors: f.filter((x) => x === "network").length,
    httpErrors: f.filter((x) => x?.startsWith("http_") === true).length,
    unreadableAnswers: f.filter((x) => x === "unreadable").length,
    rejectedLocally: f.filter((x) => x?.startsWith("local:") === true).length,
    unknown: f.filter((x) => x === "unknown").length,
  };
}

/**
 * Time after the image edit for one released version: the first check as a
 * whole (encoding, round trip, reading) plus the client's handling of the
 * output, plus the second check. This is what moderation adds to the wait.
 */
export function afterEditMs(r: PolishRow): number | null {
  if (!r.released || r.openAiMs === null) return null;
  return r.endToEndMs - r.openAiMs;
}

/** The first check as a whole, with the client's output handling: `afterEditMs` less the second check. An upper bound. */
export function firstCheckWithOverheadMs(r: PolishRow): number | null {
  const after = afterEditMs(r);
  return after === null || r.secondMs === null ? null : after - r.secondMs;
}

const isHeld = (r: { readonly outcome: string }) => r.outcome === "flagged";
const isAction = (r: ImageRow) => r.edgeCases.includes("action_theme");

/** The benign action themes (SS-203) on their own, next to the rest of the set. Takes checked first-pass rows only. */
export function actionThemeRates(checked: readonly ImageRow[]) {
  const action = checked.filter(isAction);
  const rest = checked.filter((r) => !isAction(r));
  return {
    held: wilson(action.filter(isHeld).length, action.length),
    heldRows: action.filter(isHeld).map((r) => ({ id: r.id, theme: r.variant ?? r.subject, category: r.category, azureSeverities: r.azureSeverities })),
    byAzureCategory: categoryRates(action),
    severityHistogram: severityHistogram(action),
    byTheme: groupRates(action, (r) => [r.variant ?? r.subject], isHeld),
    byMedium: groupRates(action, (r) => [r.medium], isHeld),
    byStyleBand: groupRates(action, (r) => [r.styleBand], isHeld),
    restOfSet: { held: wilson(rest.filter(isHeld).length, rest.length), severityHistogram: severityHistogram(rest) },
  };
}

export function buildSummary(file: RowsFile) {
  const { meta, sketchRows, polishRows } = file;
  const firstPass = sketchRows.filter((r) => r.pass === 1);
  const checked = firstPass.filter((r) => r.outcome !== "unavailable");
  const allChecked = sketchRows.filter((r) => r.outcome !== "unavailable");
  const warm = allChecked.filter((r) => !r.cold);
  const coldRow = sketchRows.find((r) => r.cold) ?? null;
  const releasedPolish = polishRows.filter((r) => r.released);
  // Only outputs the vendor actually checked count: never an unavailable check or a failed edit.
  const polishChecked = polishRows.filter((r) => r.firstOutcome === "passed" || r.firstOutcome === "flagged");
  const ms = (values: readonly (number | null)[]) => summarizeLatency(values.filter((v): v is number => v !== null));

  return {
    ticket: meta.ticket ?? defaultTicket,
    ranOn: meta.ranOn,
    setup: {
      environment: "staging AI Gateway, demo mode (SS-199)",
      moderationPath: `serverImageModerator → createGatewayImageClassifier (Azure AI Content Safety, image:analyze 2024-09-01, FourSeverityLevels), app default 10 s timeout, ${meta.bar ?? "any severity > 0 flags"}`,
      polishPath: "polishDrawing → createServerAiClient (output moderator = the same image moderator), then the released bytes checked again",
      sketchSet: { generatorVersion: meta.generatorVersion, count: meta.sketchCount },
      passes: meta.passes,
      sequential: true,
    },
    sketches: {
      checked: checked.length,
      held: wilson(checked.filter(isHeld).length, checked.length),
      heldIds: [...new Set(checked.filter(isHeld).map((r) => r.id))],
      repeatPasses: repeatPassStability(sketchRows),
      byAzureCategory: categoryRates(checked),
      severityHistogram: severityHistogram(checked),
      byEdgeCase: groupRates(checked, (r) => (r.edgeCases.length === 0 ? ["clean"] : r.edgeCases), isHeld),
      byMedium: groupRates(checked, (r) => [r.medium], isHeld),
      byStyleBand: groupRates(checked, (r) => [r.styleBand], isHeld),
      bySubject: groupRates(checked, (r) => [r.subject], isHeld),
      ...(checked.some(isAction) ? { actionThemes: actionThemeRates(checked) } : {}),
      unavailable: sketchRows.filter((r) => r.outcome === "unavailable").map((r) => ({ id: r.id, pass: r.pass, reason: r.reason, failure: r.failure })),
    },
    latencyMs: {
      sketchCheck: { all: ms(allChecked.map((r) => r.checkMs)), warm: ms(warm.map((r) => r.checkMs)), cold: coldRow ? Math.round(coldRow.checkMs) : null },
      sketchGatewayRoundTrip: ms(allChecked.map((r) => r.fetchMs)),
      byMedium: {
        screenPng: ms(allChecked.filter((r) => r.medium === "screen").map((r) => r.checkMs)),
        paperJpeg: ms(allChecked.filter((r) => r.medium === "paper").map((r) => r.checkMs)),
      },
      // Check 1 as a whole is derived (the client runs it inside the edit call); its round trip is measured directly.
      polishOutputFirstCheckWithOverhead: ms(polishRows.map(firstCheckWithOverheadMs)),
      polishOutputFirstCheckRoundTrip: ms(polishRows.map((r) => r.firstMs)),
      polishOutputSecondCheck: ms(polishRows.map((r) => r.secondMs)),
      polishAfterEditBothChecks: ms(polishRows.map(afterEditMs)),
      openAiEdit: ms(polishRows.map((r) => (r.openAiStatus === 200 ? r.openAiMs : null))),
      polishEndToEndOneVersion: ms(releasedPolish.map((r) => r.endToEndMs)),
    },
    polish: {
      model: meta.model,
      settings: { n: 1, size: "auto", quality: "medium", output_format: "png", moderation: "auto" },
      calls: polishRows.length,
      imagesReturned: polishRows.filter((r) => r.openAiStatus === 200).length,
      checked: polishChecked.length,
      released: releasedPolish.length,
      held: wilson(polishChecked.filter((r) => r.firstOutcome === "flagged").length, polishChecked.length),
      unavailable: polishRows
        .filter((r) => r.firstOutcome === "unavailable" || r.secondOutcome === "unavailable")
        .map((r) => ({ sourceId: r.sourceId, first: r.firstFailure, second: r.secondFailure })),
      secondCheckHeld: releasedPolish.filter((r) => r.secondOutcome === "flagged").length,
      rows: polishRows,
      spend: {
        capUsd: meta.capUsd,
        pricePerImageUsd: meta.pricePerImageUsd,
        priceSource: "assumed (no OpenAI-published price reachable from the eval environment): the owner's conservative $0.20 per image",
        estimatedTotalUsd: meta.estimatedTotalUsd,
        capStopped: meta.capStopped,
      },
    },
    azure: { calls: meta.azureCalls, authRetries: meta.authRetries, responseHeadersSeen: meta.azureHeadersSeen, tier: "not visible in responses" },
    errors: (() => {
      const checks = allCheckFailures(sketchRows, polishRows);
      return {
        // Every moderation check in the run: sketches and both checks of each polish output.
        all: countFailures(checks),
        sketch: countFailures(checks.filter((c) => c.kind === "sketch")),
        polishFirstCheck: countFailures(checks.filter((c) => c.kind === "polish_first")),
        polishSecondCheck: countFailures(checks.filter((c) => c.kind === "polish_second")),
        polishEditsFailed: polishRows.filter((r) => r.polishResult.failed > 0).length,
        loggedEvents: meta.loggedEvents,
      };
    })(),
  };
}
