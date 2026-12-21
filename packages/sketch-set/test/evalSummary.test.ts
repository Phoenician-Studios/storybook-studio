import { describe, expect, it } from "vitest";
import { classifyCheckFailure, firstModerationOutcome, wasChecked, type CheckFailure } from "../eval/outcome";
import { buildSummary, repeatPassStability, type ImageRow, type PolishRow, type RowsFile } from "../eval/summary";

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
  });
});

function polish(sourceId: string, firstOutcome: PolishRow["firstOutcome"]): PolishRow {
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
    firstAzureSeverities: null,
    firstAzureStatus: 200,
    firstMs: 800,
    secondOutcome: firstOutcome === "passed" ? "passed" : null,
    secondAzureSeverities: null,
    secondMs: firstOutcome === "passed" ? 900 : null,
    endToEndMs: 9700,
    polishResult: { failed: 0, withheld: firstOutcome === "passed" ? 0 : 1, refused: null },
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
    expect(buildSummary({ meta, sketchRows: rows, polishRows: [] }).errors).toMatchObject({
      sketchUnavailable: 5,
      timeouts: 1,
      networkErrors: 1,
      httpErrors: 1,
      unreadableAnswers: 1,
      rejectedLocally: 1,
    });
  });

  it("puts only the first pass in the false-positive interval, whatever the number of passes", () => {
    const rows = ["a", "b", "c"].flatMap((id) => [1, 2, 3].map((pass) => sketch(id, pass, "passed")));
    const s = buildSummary({ meta, sketchRows: rows, polishRows: [] });
    expect(s.sketches.held).toMatchObject({ count: 0, total: 3 });
    expect(s.sketches.repeatPasses).toMatchObject({ repeatChecks: 6, repeatHeld: 0, decisionFlips: [] });
    expect(JSON.stringify(s.sketches)).not.toContain("heldAcrossPasses");
  });

  it("reports a decision that changes between passes", () => {
    const rows = [sketch("a", 1, "passed"), sketch("a", 2, "flagged"), sketch("b", 1, "passed"), sketch("b", 2, "passed")];
    expect(repeatPassStability(rows)).toMatchObject({ repeatChecks: 2, repeatHeld: 1, decisionFlips: ["a"] });
  });

  it("keeps an unavailable output check out of the polish false-positive rate", () => {
    const s = buildSummary({ meta, sketchRows: [sketch("a", 1, "passed")], polishRows: [polish("x", "passed"), polish("y", "unavailable"), polish("z", "flagged")] });
    expect(s.polish.held).toMatchObject({ count: 1, total: 2 });
    expect(s.polish.checked).toBe(2);
    expect(s.polish.unavailable).toEqual([{ sourceId: "y", reason: "classifier_failed" }]);
    expect(s.errors.polishUnavailable).toBe(1);
  });
});
