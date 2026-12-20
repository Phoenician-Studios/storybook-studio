import { z } from "zod";
import type { AnalyticsDataset } from "./analytics";
import type { Logger } from "./log";
import { errorName } from "./scrub";

// Landing page and waitlist counts (SS-48), on Workers Analytics Engine in
// their own dataset (MARKETING_METRICS, not the product-events one). Written
// on the server when the landing page is served, when the waitlist form sends
// a confirmation email and when a confirmation link adds an address to the
// list. There is no script, pixel, cookie or beacon in the page.
//
// Nothing about the visitor: no ID (hashed or not), no IP, user agent, URL,
// referrer, address or free text. Every dimension is a closed set. Not
// consent-gated: a visitor has no family and no account to hold a consent,
// and an ID-free count of page loads isn't information about anyone. The
// user's decision (2026-12-20), interim, pending attorney review.

/**
 * The pricing variant a visitor was shown. Only `none` until the pricing test
 * (SS-46) adds its variants here; each new value needs its row in
 * docs/observability.md.
 */
export const pricingVariants = ["none"] as const;
export type PricingVariant = (typeof pricingVariants)[number];

export const marketingMetricSchema = z.discriminatedUnion("name", [
  // The landing page was served (bots and prefetches are skipped by the caller).
  z.strictObject({ name: z.literal("landing.viewed"), variant: z.enum(pricingVariants) }),
  // The waitlist form sent a new confirmation email (the first half of the double opt-in).
  z.strictObject({ name: z.literal("waitlist.joined"), variant: z.enum(pricingVariants) }),
  // A confirmation link added an address to the list (the second half). The variant isn't known here.
  z.strictObject({ name: z.literal("waitlist.confirmed") }),
]);

export type MarketingMetric = z.infer<typeof marketingMetricSchema>;
export type MarketingMetricName = MarketingMetric["name"];

/**
 * The data point layout (docs/observability.md):
 *   index1  event name
 *   blob1   event name   blob2 APP_ENV   blob3 pricing variant, or empty
 *   double1 count (1)
 */
export function marketingMetricPoint(metric: MarketingMetric, appEnv: string): { indexes: string[]; blobs: string[]; doubles: number[] } {
  const variant = "variant" in metric ? metric.variant : "";
  return { indexes: [metric.name], blobs: [metric.name, appEnv, variant], doubles: [1] };
}

/**
 * Record one count. Never throws: a count must not break the page or the
 * form. An invalid metric or a failed write is logged as a warning.
 */
export function recordMarketingMetric(
  dataset: AnalyticsDataset | undefined,
  appEnv: string,
  metric: unknown,
  log: Logger,
): "recorded" | "no_dataset" | "invalid" | "failed" {
  const parsed = marketingMetricSchema.safeParse(metric);
  if (!parsed.success) {
    log.log("warn", "marketing.metric.invalid");
    return "invalid";
  }
  if (dataset === undefined) return "no_dataset";
  try {
    dataset.writeDataPoint(marketingMetricPoint(parsed.data, appEnv));
    return "recorded";
  } catch (error) {
    log.log("warn", "marketing.metric.write_failed", { error: errorName(error) });
    return "failed";
  }
}
