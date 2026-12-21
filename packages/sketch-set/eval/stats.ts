// Statistics for the image moderation eval (SS-58). Pure functions, no I/O,
// so they can be unit tested with synthetic numbers (test/evalStats.test.ts).

/** A proportion with its Wilson score interval. */
export interface Proportion {
  readonly count: number;
  readonly total: number;
  readonly rate: number;
  readonly low: number;
  readonly high: number;
}

/** z for a two-sided 95% interval. */
export const z95 = 1.959963984540054;

/**
 * The Wilson score interval for `count` successes out of `total`. Unlike the
 * normal approximation it stays inside [0, 1] and is meaningful at 0 of n,
 * which is the case that matters for a false-positive rate on a small set.
 */
export function wilson(count: number, total: number, z: number = z95): Proportion {
  if (!Number.isInteger(count) || !Number.isInteger(total) || total < 0 || count < 0 || count > total) {
    throw new RangeError("count and total must be integers with 0 <= count <= total");
  }
  if (total === 0) return { count, total, rate: 0, low: 0, high: 1 };
  const p = count / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const centre = (p + z2 / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denom;
  // At 0 of n and n of n the bound is exactly 0 or 1; set it so rounding doesn't show 0.9999999.
  const low = count === 0 ? 0 : Math.max(0, centre - half);
  const high = count === total ? 1 : Math.min(1, centre + half);
  return { count, total, rate: p, low, high };
}

/**
 * The q-th percentile (0 to 100) by the nearest-rank method: the smallest
 * value with at least q% of the samples at or below it. Always one of the
 * samples, so it never reports a latency nobody saw.
 */
export function percentile(samples: readonly number[], q: number): number {
  if (samples.length === 0) throw new RangeError("no samples");
  if (!(q >= 0 && q <= 100)) throw new RangeError("q must be 0 to 100");
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((q / 100) * sorted.length));
  return sorted[rank - 1] as number;
}

export interface LatencySummary {
  readonly n: number;
  readonly min: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
  readonly mean: number;
}

export function summarizeLatency(samples: readonly number[]): LatencySummary | null {
  if (samples.length === 0) return null;
  const round = (v: number) => Math.round(v);
  return {
    n: samples.length,
    min: round(Math.min(...samples)),
    p50: round(percentile(samples, 50)),
    p95: round(percentile(samples, 95)),
    p99: round(percentile(samples, 99)),
    max: round(Math.max(...samples)),
    mean: round(samples.reduce((a, b) => a + b, 0) / samples.length),
  };
}

/**
 * Held counts grouped by tag (an edge case, a medium, a category...). Each
 * item may carry several tags; an item counts once in every group it is in.
 */
export function groupRates<T>(
  items: readonly T[],
  tagsOf: (item: T) => readonly string[],
  isHeld: (item: T) => boolean,
): Readonly<Record<string, Proportion>> {
  const groups = new Map<string, { held: number; total: number }>();
  for (const item of items) {
    for (const tag of new Set(tagsOf(item))) {
      const g = groups.get(tag) ?? { held: 0, total: 0 };
      g.total += 1;
      if (isHeld(item)) g.held += 1;
      groups.set(tag, g);
    }
  }
  return Object.fromEntries([...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([tag, g]) => [tag, wilson(g.held, g.total)]));
}

/**
 * The spend cap for paid image calls. `allows(next)` is true only while the
 * estimated total, plus the worst-case cost of the next call, stays within
 * the cap. A retry is a call like any other and is charged the same way.
 */
export class SpendCap {
  private spentUsd = 0;
  private callCount = 0;
  constructor(
    readonly capUsd: number,
    readonly maxCalls: number,
  ) {
    if (!(capUsd >= 0) || !Number.isInteger(maxCalls) || maxCalls < 0) throw new RangeError("bad cap");
  }

  allows(nextCostUsd: number): boolean {
    if (!(nextCostUsd >= 0)) return false;
    // A tiny tolerance so 10 × $0.20 doesn't fail on floating-point rounding.
    return this.callCount < this.maxCalls && this.spentUsd + nextCostUsd <= this.capUsd + 1e-9;
  }

  charge(costUsd: number): void {
    if (!(costUsd >= 0)) throw new RangeError("bad cost");
    this.spentUsd += costUsd;
    this.callCount += 1;
  }

  get spent(): number {
    return this.spentUsd;
  }

  get calls(): number {
    return this.callCount;
  }
}
