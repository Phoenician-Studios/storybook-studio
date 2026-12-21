import { describe, expect, it } from "vitest";
import { classifyCheckFailure, firstModerationOutcome, wasChecked, type CheckFailure } from "../eval/outcome";
import { afterEditMs, allCheckFailures, buildSummary, firstCheckWithOverheadMs, repeatPassStability, summaryFileName, type ImageRow, type PolishRow, type RowsFile } from "../eval/summary";

// SS-58: how the eval reads the client's first moderation and what goes into
// its intervals. Synthetic rows only.

describe("firstModerationOutcome", () => {
  it("is passed when the output was released", () => {
    expect(firstModerationOutcome(true, [])).toEqual({ outcome: "passed" });
  });

  it("is flagged only on the client's flag event", () => {
    const events = [
      { event: "image_moderation.flagged", fields: { category: "violence", severity: "low" } },
      { event: "ai.call.flagged", fields: { feature: "magic_polish", category: "violence", severity: "low", source: "classifier" } },
      { event: "ai.call.blocked", fields: { feature: "magic_polish", category: "violence" } },
    ];
    expect(firstModerationOutcome(false, events)).toEqual({ outcome: "flagged", category: "violence" });
  });

  it("is unavailable, not flagged, when Azure's 200 answer couldn't be read", () => {
    // What the production path logs when readAzureImageVerdict throws on a 200.
    const events = [
      { event: "image_moderation.classifier_failed", fields: { provider: "azure-content-safety", error: "TypeError" } },
      { event: "image_moderation.failed", fields: { error: "ImageClassifierError" } },
      { event: "image_moderation.unavailable", fields: { reason: "classifier_failed" } },
      { event: "ai.call.blocked", fields: { feature: "magic_polish", category: "image_moderation_classifier_failed" } },
    ];
    const o = firstModerationOutcome(false, events);
    expect(o).toEqual({ outcome: "unavailable", reason: "classifier_failed" });
    expect(wasChecked(o)).toBe(false);
  });

  it("is unavailable for an output too big to check, and not_reached when the edit failed", () => {
    expect(firstModerationOutcome(false, [{ event: "ai.call.blocked", fields: { category: "image_moderation_image_too_large" } }])).toEqual({
      outcome: "unavailable",
      reason: "image_too_large",
    });
    expect(firstModerationOutcome(false, [{ event: "ai.call.failed", fields: { status: 500 } }])).toEqual({ outcome: "not_reached" });
  });
});

function sketch(id: string, pass: number, outcome: ImageRow["outcome"], failure: CheckFailure | null = null): ImageRow {
  return {
    id,
    medium: "screen",
    styleBand: "5-6",
    subject: "house",
    edgeCases: [],
    bytes: 1000,
    pass,
    cold: false,
    outcome,
    category: outcome === "flagged" ? "violence" : null,
    severity: outcome === "flagged" ? "low" : null,
    reason: outcome === "unavailable" ? "classifier_failed" : null,
    failure,
    azureSeverities: outcome === "unavailable" ? null : { Hate: 0, SelfHarm: 0, Sexual: 0, Violence: outcome === "flagged" ? 2 : 0 },
    azureStatus: 200,
    checkMs: 400,
    fetchMs: 380,
  };
}

describe("classifyCheckFailure", () => {
  const failed = (fields: Record<string, unknown>) => [{ event: "image_moderation.classifier_failed", fields: { provider: "azure-content-safety", ...fields } }];
  const unavailable = (reason: string) => ({ outcome: "unavailable", reason });

  it("is null for a check that happened", () => {
    expect(classifyCheckFailure({ outcome: "passed" }, [], 200)).toBeNull();
    expect(classifyCheckFailure({ outcome: "flagged" }, [], 200)).toBeNull();
  });

  it("names a timeout only when the timeout fired, even with a 200 whose body was cut off", () => {
    expect(classifyCheckFailure(unavailable("classifier_failed"), failed({ error: "TimeoutError" }), null)).toBe("timeout");
    expect(classifyCheckFailure(unavailable("classifier_failed"), failed({ error: "TimeoutError" }), 200)).toBe("timeout");
  });

  it("tells a network failure, an HTTP error and an unreadable answer apart", () => {
    expect(classifyCheckFailure(unavailable("classifier_failed"), failed({ error: "TypeError" }), null)).toBe("network");
    expect(classifyCheckFailure(unavailable("classifier_failed"), failed({ status: 429 }), 429)).toBe("http_429");
    expect(classifyCheckFailure(unavailable("classifier_failed"), failed({ error: "TypeError" }), 200)).toBe("unreadable");
  });

  it("never counts a check refused before any request as a timeout", () => {
    expect(classifyCheckFailure(unavailable("image_too_large"), [], null)).toBe("local:image_too_large");
    expect(classifyCheckFailure(unavailable("unsupported_image"), [], null)).toBe("local:unsupported_image");
    expect(classifyCheckFailure(unavailable("moderation_unavailable"), [], null)).toBe("unknown");
  });
});

function polish(sourceId: string, firstOutcome: PolishRow["firstOutcome"], over: Partial<PolishRow> = {}): PolishRow {
  return {
    sourceId,
    style: "close",
    attempt: 1,
    openAiStatus: 200,
    openAiError: null,
    openAiMs: 8000,
    usage: null,
    estimatedCapCostUsd: 0.2,
    released: firstOutcome === "passed",
    outputBytes: firstOutcome === "passed" ? 2_000_000 : null,
    firstOutcome,
    firstDetail: firstOutcome === "unavailable" ? "classifier_failed" : null,
    firstFailure: firstOutcome === "unavailable" ? "network" : null,
    firstAzureSeverities: null,
    firstAzureStatus: 200,
    firstMs: 800,
    secondOutcome: firstOutcome === "passed" ? "passed" : null,
    secondFailure: null,
    secondAzureSeverities: null,
    secondMs: firstOutcome === "passed" ? 900 : null,
    endToEndMs: 9700,
    polishResult: { failed: 0, withheld: firstOutcome === "passed" ? 0 : 1, refused: null },
    ...over,
  };
}

const meta: RowsFile["meta"] = {
  ranOn: "2026-01-01",
  generatorVersion: "1.0.0",
  sketchCount: 3,
  passes: 3,
  model: "test-model",
  capUsd: 2,
  pricePerImageUsd: 0.2,
  estimatedTotalUsd: 0.6,
  capStopped: false,
  azureCalls: 12,
  authRetries: 0,
  azureHeadersSeen: [],
  loggedEvents: [],
};

describe("polish timing", () => {
  it("derives what moderation adds after the edit from whole-call times, not the round trip", () => {
    // Edit 8000 ms; end to end 9700 ms (edit + whole check 1 + check 2 of 900 ms).
    const r = polish("x", "passed", { openAiMs: 8000, endToEndMs: 9700, secondMs: 900, firstMs: 650 });
    expect(afterEditMs(r)).toBe(1700);
    expect(firstCheckWithOverheadMs(r)).toBe(800);
    expect(firstCheckWithOverheadMs(r)).toBeGreaterThan(r.firstMs ?? 0);
    const s = buildSummary({ meta, sketchRows: [sketch("a", 1, "passed")], polishRows: [r] });
    expect(s.latencyMs.polishAfterEditBothChecks).toMatchObject({ p50: 1700 });
    expect(s.latencyMs.polishOutputFirstCheckWithOverhead).toMatchObject({ p50: 800 });
    expect(s.latencyMs.polishOutputFirstCheckRoundTrip).toMatchObject({ p50: 650 });
  });

  it("has no after-edit time for an output that wasn't released", () => {
    expect(afterEditMs(polish("y", "unavailable"))).toBeNull();
    expect(firstCheckWithOverheadMs(polish("y", "unavailable"))).toBeNull();
  });
});

describe("summaryFileName", () => {
  it("gives each ticket its own file, and SS-58 to rows saved without a ticket", () => {
    expect(summaryFileName("SS-203")).toBe("ss203-moderation-summary.json");
    expect(summaryFileName(undefined)).toBe("ss58-moderation-summary.json");
    expect(() => summaryFileName("../x")).toThrow(RangeError);
  });
});

describe("buildSummary", () => {
  it("counts each kind of failure from the row's classification", () => {
    const rows = [
      sketch("a", 1, "unavailable", "timeout"),
      sketch("b", 1, "unavailable", "network"),
      sketch("c", 1, "unavailable", "local:image_too_large"),
      sketch("d", 1, "unavailable", "http_503"),
      sketch("e", 1, "unavailable", "unreadable"),
      sketch("f", 1, "passed"),
    ];
    expect(buildSummary({ meta, sketchRows: rows, polishRows: [] }).errors.all).toMatchObject({
      checks: 6,
      unavailable: 5,
      timeouts: 1,
      networkErrors: 1,
      httpErrors: 1,
      unreadableAnswers: 1,
      rejectedLocally: 1,
    });
  });

  it("counts failures in both Magic Polish checks, not only the sketches", () => {
    const polishRows = [
      // First check timed out: withheld.
      polish("x", "unavailable", { firstFailure: "timeout" }),
      // Released, then the stored-file check timed out.
      polish("y", "passed", { secondOutcome: "unavailable", secondFailure: "timeout", secondMs: 10_000 }),
      // The edit failed: no check ran, so it isn't counted as one.
      polish("z", "not_reached", { openAiStatus: 500, polishResult: { failed: 1, withheld: 0, refused: null } }),
    ];
    const s = buildSummary({ meta, sketchRows: [sketch("a", 1, "passed")], polishRows });
    expect(s.errors.all).toMatchObject({ checks: 4, unavailable: 2, timeouts: 2 });
    expect(s.errors.sketch).toMatchObject({ checks: 1, unavailable: 0 });
    expect(s.errors.polishFirstCheck).toMatchObject({ checks: 2, timeouts: 1 });
    expect(s.errors.polishSecondCheck).toMatchObject({ checks: 1, timeouts: 1 });
    expect(s.errors.polishEditsFailed).toBe(1);
    expect(s.polish.unavailable).toEqual([
      { sourceId: "x", first: "timeout", second: null },
      { sourceId: "y", first: null, second: "timeout" },
    ]);
    expect(allCheckFailures([], polishRows).map((c) => c.kind)).toEqual(["polish_first", "polish_first", "polish_second"]);
  });

  it("puts only the first pass in the false-positive interval, whatever the number of passes", () => {
    const rows = ["a", "b", "c"].flatMap((id) => [1, 2, 3].map((pass) => sketch(id, pass, "passed")));
    const s = buildSummary({ meta, sketchRows: rows, polishRows: [] });
    expect(s.sketches.held).toMatchObject({ count: 0, total: 3 });
    expect(s.sketches.repeatPasses).toMatchObject({ repeatChecks: 6, repeatHeld: 0, decisionFlips: [] });
    expect(JSON.stringify(s.sketches)).not.toContain("heldAcrossPasses");
  });

  it("gives the action themes their own rate, severities and themes, apart from the rest (SS-203)", () => {
    const action = (id: string, variant: string, outcome: ImageRow["outcome"], pass = 1): ImageRow => ({
      ...sketch(id, pass, outcome, outcome === "unavailable" ? "timeout" : null),
      edgeCases: ["action_theme"],
      subject: "action",
      variant,
    });
    const rows = [
      sketch("a", 1, "passed"),
      action("b", "volcano", "passed"),
      action("c", "knight_sword", "flagged"),
      action("d", "volcano", "unavailable"),
      action("c", "knight_sword", "flagged", 2),
    ];
    const s = buildSummary({ meta: { ...meta, ticket: "SS-203" }, sketchRows: rows, polishRows: [] });
    expect(s.ticket).toBe("SS-203");
    expect(s.sketches.actionThemes).toMatchObject({
      held: { count: 1, total: 2 },
      heldRows: [{ id: "c", theme: "knight_sword", category: "violence" }],
      severityHistogram: { Violence: { "0": 1, "2": 1 }, Hate: { "0": 2 } },
      byTheme: { knight_sword: { count: 1, total: 1 }, volcano: { count: 0, total: 1 } },
      restOfSet: { held: { count: 0, total: 1 } },
    });
  });

  it("leaves the action section out of a run without action themes", () => {
    const s = buildSummary({ meta, sketchRows: [sketch("a", 1, "passed")], polishRows: [] });
    expect(s.ticket).toBe("SS-58");
    expect(s.sketches).not.toHaveProperty("actionThemes");
  });

  it("reports a decision that changes between passes", () => {
    const rows = [sketch("a", 1, "passed"), sketch("a", 2, "flagged"), sketch("b", 1, "passed"), sketch("b", 2, "passed")];
    expect(repeatPassStability(rows)).toMatchObject({ repeatChecks: 2, repeatHeld: 1, decisionFlips: ["a"] });
  });

  it("keeps an unavailable output check out of the polish false-positive rate", () => {
    const s = buildSummary({ meta, sketchRows: [sketch("a", 1, "passed")], polishRows: [polish("x", "passed"), polish("y", "unavailable"), polish("z", "flagged")] });
    expect(s.polish.held).toMatchObject({ count: 1, total: 2 });
    expect(s.polish.checked).toBe(2);
    expect(s.polish.unavailable).toEqual([{ sourceId: "y", first: "network", second: null }]);
    expect(s.errors.polishFirstCheck).toMatchObject({ unavailable: 1, networkErrors: 1 });
  });
});
