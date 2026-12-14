import { z } from "zod";
import type { AnalyticsDataset } from "./analytics";
import type { Logger } from "./log";
import { errorName } from "./scrub";

// The safety metric "time to resolve flags" (product plan §9, SS-110), on
// Workers Analytics Engine in its own dataset (SAFETY_METRICS, not the
// product-events one). One data point each time a reviewer resolves a flag
// or clears a book's review hold: what kind of item it was, its source and
// category, the decision and how long it took.
//
// Nothing about a family, a child, a book or the reviewer: no ID (hashed or
// not), no title, no text. Every dimension is a closed set, so nothing a user
// wrote can reach it. Not consent-gated: it measures our own review process
// across the whole service (security and integrity, an internal operation),
// not any family's use of the product. Interim, pending attorney review.

/** Kept in step with `moderationSources` and `reviewHolds` in packages/db (a test there checks). */
export const reviewMetricSources = ["text_filter", "image_moderation", "ai_output", "user_report", "staff", "needs_review", "blocked"] as const;

/** Kept in step with `moderationCategories` in packages/db (a test there checks); `none` for a book hold. */
export const reviewMetricCategories = [
  "personal_info",
  "profanity",
  "unsafe_image",
  "fan_art",
  "abuse_disclosure",
  "other",
  "sexual_content",
  "violence",
  "self_harm",
  "hate",
  "dangerous_activity",
  "grooming",
  "none",
] as const;

export const reviewMetricSchema = z.strictObject({
  item: z.enum(["flag", "book_hold"]),
  source: z.enum(reviewMetricSources),
  category: z.enum(reviewMetricCategories),
  decision: z.enum(["approve", "block"]),
  /** From the flag being raised (or the hold set) to the decision, in milliseconds. At most a little over the 24-month backstop. */
  msToResolve: z.number().int().min(0).max(800 * 86_400_000),
});

export type ReviewMetric = z.infer<typeof reviewMetricSchema>;

/**
 * The data point layout (docs/observability.md):
 *   index1  "review.resolved"
 *   blob1   "review.resolved"   blob2 APP_ENV   blob3 item   blob4 source   blob5 category   blob6 decision
 *   double1 count (1)   double2 milliseconds to resolve
 */
export function reviewMetricPoint(metric: ReviewMetric, appEnv: string): { indexes: string[]; blobs: string[]; doubles: number[] } {
  return {
    indexes: ["review.resolved"],
    blobs: ["review.resolved", appEnv, metric.item, metric.source, metric.category, metric.decision],
    doubles: [1, metric.msToResolve],
  };
}

/**
 * Record one resolution. Never throws: a metric must not undo a reviewer's
 * decision. An invalid metric or a failed write is logged as a warning.
 */
export function recordReviewMetric(dataset: AnalyticsDataset | undefined, appEnv: string, metric: unknown, log: Logger): "recorded" | "no_dataset" | "invalid" | "failed" {
  const parsed = reviewMetricSchema.safeParse(metric);
  if (!parsed.success) {
    log.log("warn", "review.metric.invalid");
    return "invalid";
  }
  if (dataset === undefined) return "no_dataset";
  try {
    dataset.writeDataPoint(reviewMetricPoint(parsed.data, appEnv));
    return "recorded";
  } catch (error) {
    log.log("warn", "review.metric.write_failed", { error: errorName(error) });
    return "failed";
  }
}
