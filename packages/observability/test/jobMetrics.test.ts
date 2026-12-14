import { describe, expect, it } from "vitest";
import { recordRetentionMetric, retentionMetricPoint, type AnalyticsDataset, type Logger } from "../src";

// Retention sweep metrics (SS-115): counts per rule, no identifiers.

function memoryLog(): Logger & { events: string[] } {
  const events: string[] = [];
  return { events, log: (_level, event) => void events.push(event) };
}

function dataset(): AnalyticsDataset & { points: unknown[] } {
  const points: unknown[] = [];
  return { points, writeDataPoint: (p) => void points.push(p) };
}

const metric = { rule: "untouched-drafts", outcome: "completed", deleted: 3, warned: 2, held: 1, pending: 0 } as const;

describe("retention metrics", () => {
  it("writes one point with the rule, outcome and counts only", () => {
    const ds = dataset();
    expect(recordRetentionMetric(ds, "staging", metric, memoryLog())).toBe("recorded");
    expect(ds.points).toEqual([
      { indexes: ["untouched-drafts"], blobs: ["retention.rule", "staging", "untouched-drafts", "completed"], doubles: [3, 2, 1, 0] },
    ]);
    expect(retentionMetricPoint(metric, "local").blobs).toHaveLength(4);
  });

  it("rejects extra fields (an ID, say) and anything that isn't a rule name", () => {
    const log = memoryLog();
    const ds = dataset();
    expect(recordRetentionMetric(ds, "local", { ...metric, familyId: "fam-synthetic" }, log)).toBe("invalid");
    expect(recordRetentionMetric(ds, "local", { ...metric, rule: "Synthetic Draft Title" }, log)).toBe("invalid");
    expect(recordRetentionMetric(ds, "local", { ...metric, deleted: -1 }, log)).toBe("invalid");
    expect(ds.points).toEqual([]);
    expect(log.events).toEqual(["retention.metric.invalid", "retention.metric.invalid", "retention.metric.invalid"]);
  });

  it("never throws: no dataset, or a failing write", () => {
    const log = memoryLog();
    expect(recordRetentionMetric(undefined, "local", metric, log)).toBe("no_dataset");
    const broken: AnalyticsDataset = {
      writeDataPoint: () => {
        throw new Error("synthetic");
      },
    };
    expect(recordRetentionMetric(broken, "local", metric, log)).toBe("failed");
    expect(log.events).toEqual(["retention.metric.write_failed"]);
  });
});
