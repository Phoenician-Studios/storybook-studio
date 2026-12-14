import { z } from "zod";
import type { AnalyticsDataset } from "./analytics";
import type { Logger } from "./log";
import { errorName } from "./scrub";

// Operational metrics for the nightly retention sweep (SS-115), on Workers
// Analytics Engine in its own dataset (not the product-events one). One data
// point per rule per night: the rule's name, how it ended and its counts.
// Nothing about a family: no ID (hashed or not), no title, no content. The
// rule name is a closed set of the jobs Worker's own rule names, so it can't
// carry anything a user wrote. Not consent-gated: it describes what our own
// job did across the whole database, not any family's use of the product.

const ruleName = z.string().regex(/^[a-z][a-z0-9-]{1,40}$/);

export const retentionMetricSchema = z.strictObject({
  rule: ruleName,
  outcome: z.enum(["completed", "failed"]),
  /** Rows or objects deleted. */
  deleted: z.number().int().min(0),
  /** Warnings recorded or emails sent. */
  warned: z.number().int().min(0),
  /** Due, but kept: legal hold, or the warning not old enough yet. */
  held: z.number().int().min(0),
  /** Files whose R2 deletion is left for the next night, or deletions past their target. */
  pending: z.number().int().min(0),
});

export type RetentionMetric = z.infer<typeof retentionMetricSchema>;

/**
 * The data point layout (docs/observability.md):
 *   index1  rule name
 *   blob1   "retention.rule"   blob2 APP_ENV   blob3 rule name   blob4 outcome
 *   double1 deleted   double2 warned   double3 held   double4 pending
 */
export function retentionMetricPoint(metric: RetentionMetric, appEnv: string): { indexes: string[]; blobs: string[]; doubles: number[] } {
  return {
    indexes: [metric.rule],
    blobs: ["retention.rule", appEnv, metric.rule, metric.outcome],
    doubles: [metric.deleted, metric.warned, metric.held, metric.pending],
  };
}

/**
 * Record one rule's counts. Never throws: monitoring must not fail a
 * deletion. An invalid metric or a failed write is logged as a warning.
 */
export function recordRetentionMetric(dataset: AnalyticsDataset | undefined, appEnv: string, metric: unknown, log: Logger): "recorded" | "no_dataset" | "invalid" | "failed" {
  const parsed = retentionMetricSchema.safeParse(metric);
  if (!parsed.success) {
    log.log("warn", "retention.metric.invalid");
    return "invalid";
  }
  if (dataset === undefined) return "no_dataset";
  try {
    dataset.writeDataPoint(retentionMetricPoint(parsed.data, appEnv));
    return "recorded";
  } catch (error) {
    log.log("warn", "retention.metric.write_failed", { rule: parsed.data.rule, error: errorName(error) });
    return "failed";
  }
}
