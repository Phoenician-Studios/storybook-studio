import { describe, expect, it } from "vitest";
import { marketingMetricPoint, recordMarketingMetric, type AnalyticsDataset, type Logger } from "../src";

// Landing page and waitlist counts (SS-48): an event name, the environment and a closed-set variant. No identifiers.

function memoryLog(): Logger & { events: string[] } {
  const events: string[] = [];
  return { events, log: (_level, event) => void events.push(event) };
}

function dataset(): AnalyticsDataset & { points: unknown[] } {
  const points: unknown[] = [];
  return { points, writeDataPoint: (p) => void points.push(p) };
}

describe("marketing metrics", () => {
  it("writes one point per event with the name, environment and variant only", () => {
    const ds = dataset();
    const log = memoryLog();
    expect(recordMarketingMetric(ds, "staging", { name: "landing.viewed", variant: "none" }, log)).toBe("recorded");
    expect(recordMarketingMetric(ds, "staging", { name: "waitlist.joined", variant: "none" }, log)).toBe("recorded");
    expect(recordMarketingMetric(ds, "staging", { name: "waitlist.confirmed" }, log)).toBe("recorded");
    expect(ds.points).toEqual([
      { indexes: ["landing.viewed"], blobs: ["landing.viewed", "staging", "none"], doubles: [1] },
      { indexes: ["waitlist.joined"], blobs: ["waitlist.joined", "staging", "none"], doubles: [1] },
      { indexes: ["waitlist.confirmed"], blobs: ["waitlist.confirmed", "staging", ""], doubles: [1] },
    ]);
    expect(log.events).toEqual([]);
    expect(marketingMetricPoint({ name: "landing.viewed", variant: "none" }, "local").blobs).toHaveLength(3);
  });

  it("rejects anything about the visitor (an email, an IP, a user agent, a URL), unknown events and variants", () => {
    const log = memoryLog();
    const ds = dataset();
    const viewed = { name: "landing.viewed", variant: "none" };
    expect(recordMarketingMetric(ds, "local", { ...viewed, email: "parent@example.test" }, log)).toBe("invalid");
    expect(recordMarketingMetric(ds, "local", { ...viewed, ip: "192.0.2.1" }, log)).toBe("invalid");
    expect(recordMarketingMetric(ds, "local", { ...viewed, userAgent: "Synthetic/1.0" }, log)).toBe("invalid");
    expect(recordMarketingMetric(ds, "local", { ...viewed, url: "https://example.test/?utm_source=x" }, log)).toBe("invalid");
    expect(recordMarketingMetric(ds, "local", { name: "landing.viewed", variant: "Synthetic price" }, log)).toBe("invalid");
    expect(recordMarketingMetric(ds, "local", { name: "landing.viewed" }, log)).toBe("invalid");
    expect(recordMarketingMetric(ds, "local", { name: "waitlist.confirmed", variant: "none" }, log)).toBe("invalid");
    expect(recordMarketingMetric(ds, "local", { name: "page.clicked" }, log)).toBe("invalid");
    expect(ds.points).toEqual([]);
    expect(log.events).toHaveLength(8);
  });

  it("never throws: no dataset, or a failing write", () => {
    const log = memoryLog();
    expect(recordMarketingMetric(undefined, "local", { name: "waitlist.confirmed" }, log)).toBe("no_dataset");
    const failing: AnalyticsDataset = {
      writeDataPoint: () => {
        throw new TypeError("synthetic failure");
      },
    };
    expect(recordMarketingMetric(failing, "local", { name: "waitlist.confirmed" }, log)).toBe("failed");
    expect(log.events).toEqual(["marketing.metric.write_failed"]);
  });
});
