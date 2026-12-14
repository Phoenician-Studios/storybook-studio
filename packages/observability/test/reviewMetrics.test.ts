import { describe, expect, it } from "vitest";
import { recordReviewMetric, reviewMetricPoint, type AnalyticsDataset, type Logger } from "../src";

// Time to resolve flags (product plan §9, SS-110): closed-set dimensions and a duration, no identifiers.

function memoryLog(): Logger & { events: string[] } {
  const events: string[] = [];
  return { events, log: (_level, event) => void events.push(event) };
}

function dataset(): AnalyticsDataset & { points: unknown[] } {
  const points: unknown[] = [];
  return { points, writeDataPoint: (p) => void points.push(p) };
}

const metric = { item: "flag", source: "text_filter", category: "personal_info", decision: "approve", msToResolve: 3_600_000 } as const;

describe("review metrics", () => {
  it("writes one point with the item, source, category, decision and duration only", () => {
    const ds = dataset();
    expect(recordReviewMetric(ds, "staging", metric, memoryLog())).toBe("recorded");
    expect(ds.points).toEqual([
      { indexes: ["review.resolved"], blobs: ["review.resolved", "staging", "flag", "text_filter", "personal_info", "approve"], doubles: [1, 3_600_000] },
    ]);
    expect(reviewMetricPoint({ ...metric, item: "book_hold", source: "needs_review", category: "none" }, "local").blobs).toHaveLength(6);
  });

  it("rejects extra fields (an ID, a reviewer, a title) and values outside the closed sets", () => {
    const log = memoryLog();
    const ds = dataset();
    expect(recordReviewMetric(ds, "local", { ...metric, flagId: "flag-synthetic" }, log)).toBe("invalid");
    expect(recordReviewMetric(ds, "local", { ...metric, staffId: "staff-1" }, log)).toBe("invalid");
    expect(recordReviewMetric(ds, "local", { ...metric, category: "Synthetic Book Title" }, log)).toBe("invalid");
    expect(recordReviewMetric(ds, "local", { ...metric, msToResolve: -1 }, log)).toBe("invalid");
    expect(recordReviewMetric(ds, "local", { ...metric, decision: "escalate" }, log)).toBe("invalid");
    expect(ds.points).toEqual([]);
    expect(log.events).toHaveLength(5);
  });

  it("never throws: no dataset, or a failing write", () => {
    const log = memoryLog();
    expect(recordReviewMetric(undefined, "local", metric, log)).toBe("no_dataset");
    const failing: AnalyticsDataset = {
      writeDataPoint: () => {
        throw new TypeError("synthetic failure");
      },
    };
    expect(recordReviewMetric(failing, "local", metric, log)).toBe("failed");
    expect(log.events).toEqual(["review.metric.write_failed"]);
  });
});
