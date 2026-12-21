import { describe, expect, it } from "vitest";
import { groupRates, percentile, SpendCap, summarizeLatency, wilson } from "../eval/stats";

// SS-58: the moderation eval's statistics, on synthetic numbers only.

describe("wilson", () => {
  it("gives a non-zero upper bound at 0 of n", () => {
    const r = wilson(0, 60);
    expect(r.rate).toBe(0);
    expect(r.low).toBe(0);
    // The standard Wilson upper bound for 0/60 at 95% is about 6.0%.
    expect(r.high).toBeCloseTo(0.0602, 3);
  });

  it("matches a known value at 5 of 60", () => {
    const r = wilson(5, 60);
    expect(r.rate).toBeCloseTo(0.0833, 4);
    expect(r.low).toBeCloseTo(0.0361, 3);
    expect(r.high).toBeCloseTo(0.1810, 3);
  });

  it("is symmetric and stays inside [0, 1]", () => {
    const a = wilson(3, 10);
    const b = wilson(7, 10);
    expect(a.low).toBeCloseTo(1 - b.high, 10);
    expect(a.high).toBeCloseTo(1 - b.low, 10);
    const all = wilson(10, 10);
    expect(all.high).toBe(1);
    expect(all.low).toBeGreaterThan(0.6);
  });

  it("handles an empty group and rejects bad input", () => {
    expect(wilson(0, 0)).toEqual({ count: 0, total: 0, rate: 0, low: 0, high: 1 });
    expect(() => wilson(3, 2)).toThrow(RangeError);
    expect(() => wilson(-1, 2)).toThrow(RangeError);
    expect(() => wilson(0.5, 2)).toThrow(RangeError);
  });
});

describe("percentile", () => {
  const samples = Array.from({ length: 100 }, (_, i) => 100 - i); // 100..1, unsorted

  it("uses nearest rank and returns a sample", () => {
    expect(percentile(samples, 50)).toBe(50);
    expect(percentile(samples, 95)).toBe(95);
    expect(percentile(samples, 99)).toBe(99);
    expect(percentile(samples, 100)).toBe(100);
    expect(percentile(samples, 0)).toBe(1);
    expect(percentile([300, 100, 200], 50)).toBe(200);
  });

  it("doesn't change its input and rejects bad input", () => {
    const input = [3, 1, 2];
    percentile(input, 50);
    expect(input).toEqual([3, 1, 2]);
    expect(() => percentile([], 50)).toThrow(RangeError);
    expect(() => percentile([1], 101)).toThrow(RangeError);
  });

  it("summarizes latency", () => {
    expect(summarizeLatency([])).toBeNull();
    expect(summarizeLatency([10, 20, 30, 40])).toEqual({ n: 4, min: 10, p50: 20, p95: 40, p99: 40, max: 40, mean: 25 });
  });
});

describe("groupRates", () => {
  it("counts an item once in each of its groups", () => {
    const items = [
      { tags: ["heavy_colour", "paper"], held: true },
      { tags: ["heavy_colour", "heavy_colour"], held: false },
      { tags: ["paper"], held: false },
      { tags: [], held: true },
    ];
    const rates = groupRates(items, (i) => i.tags, (i) => i.held);
    expect(Object.keys(rates)).toEqual(["heavy_colour", "paper"]);
    expect(rates.heavy_colour).toMatchObject({ count: 1, total: 2 });
    expect(rates.paper).toMatchObject({ count: 1, total: 2 });
  });
});

describe("SpendCap", () => {
  it("allows exactly ten calls at $0.20 under a $2 cap, then stops", () => {
    const cap = new SpendCap(2, 10);
    let made = 0;
    while (cap.allows(0.2)) {
      cap.charge(0.2);
      made += 1;
    }
    expect(made).toBe(10);
    expect(cap.spent).toBeCloseTo(2, 10);
  });

  it("stops at the call limit even under the dollar cap, and counts retries", () => {
    const cap = new SpendCap(2, 3);
    cap.charge(0.01);
    cap.charge(0.01); // a retry is charged too
    cap.charge(0.01);
    expect(cap.calls).toBe(3);
    expect(cap.allows(0.01)).toBe(false);
  });

  it("refuses a call that would pass the cap, and a nonsense cost", () => {
    const cap = new SpendCap(1, 10);
    cap.charge(0.9);
    expect(cap.allows(0.2)).toBe(false);
    expect(cap.allows(0.1)).toBe(true);
    expect(cap.allows(Number.NaN)).toBe(false);
    expect(() => cap.charge(-1)).toThrow(RangeError);
  });
});
