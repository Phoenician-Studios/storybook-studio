import { describe, expect, it } from "vitest";
import { imageSizeBucket, recordAiImageMetric, scrubFields, type AnalyticsDataset, type Logger } from "../src";

// Image output sizes (SS-202): a bucket, never the size, an ID or the image.

function memoryLog(): Logger & { events: string[] } {
  const events: string[] = [];
  return { events, log: (_level, event) => void events.push(event) };
}

function dataset(): AnalyticsDataset & { points: unknown[] } {
  const points: unknown[] = [];
  return { points, writeDataPoint: (p) => void points.push(p) };
}

const metric = { feature: "magic_polish", size: "over_4mb", outcome: "withheld" } as const;
const mib = 1024 * 1024;

describe("AI image size metrics", () => {
  it.each([
    [1, "up_to_1mb"],
    [mib, "up_to_1mb"],
    [mib + 1, "1_to_2mb"],
    [2 * mib + 1, "2_to_3mb"],
    [3 * mib + 1, "3_to_4mb"],
    [4 * mib, "3_to_4mb"],
    [4 * mib + 1, "over_4mb"],
  ])("puts %i bytes in %s", (bytes, bucket) => {
    expect(imageSizeBucket(bytes)).toBe(bucket);
  });

  it("writes one point with the feature, bucket and outcome only", () => {
    const ds = dataset();
    expect(recordAiImageMetric(ds, "staging", metric, memoryLog())).toBe("recorded");
    expect(ds.points).toEqual([{ indexes: ["ai.image_output"], blobs: ["ai.image_output", "staging", "magic_polish", "over_4mb", "withheld"], doubles: [1] }]);
  });

  it("rejects extra fields (an ID or the exact size, say) and anything outside the closed sets", () => {
    const log = memoryLog();
    const ds = dataset();
    for (const bad of [{ ...metric, familyId: "fam-synthetic" }, { ...metric, bytes: 4_200_000 }, { ...metric, size: "4200000" }, { ...metric, feature: "story_coach" }]) {
      expect(recordAiImageMetric(ds, "local", bad, log)).toBe("invalid");
    }
    expect(ds.points).toEqual([]);
    expect(new Set(log.events)).toEqual(new Set(["ai.image_metric.invalid"]));
  });

  it("never throws: no dataset, or a failing write", () => {
    const log = memoryLog();
    expect(recordAiImageMetric(undefined, "local", metric, log)).toBe("no_dataset");
    const broken: AnalyticsDataset = {
      writeDataPoint: () => {
        throw new Error("synthetic");
      },
    };
    expect(recordAiImageMetric(broken, "local", metric, log)).toBe("failed");
    expect(log.events).toEqual(["ai.image_metric.write_failed"]);
  });

  it("keeps the bucket counts readable in a scrubbed log line", () => {
    expect(scrubFields({ outputSizes: { over_4mb: 3 } })).toEqual({ outputSizes: { over_4mb: 3 } });
  });
});
