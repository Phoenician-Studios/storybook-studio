import { z } from "zod";
import type { AnalyticsDataset } from "./analytics";
import type { Logger } from "./log";
import { errorName } from "./scrub";

// How big the image model's outputs are (SS-202), on Workers Analytics Engine
// in its own dataset (AI_METRICS, not the product-events one). Image
// moderation takes at most 4 MB per image and a bigger output is withheld, so
// this shows how close outputs come to that limit and how often one crosses
// it. One data point per image the model returned: the feature, a size bucket
// and whether the image was released.
//
// Never the exact size, the image, a prompt or an ID (hashed or not): every
// dimension is a closed set. Not consent-gated: it measures our own safety
// pipeline across the whole service, not any family's use of the product.
// Interim, pending attorney review, like the safety metrics.

const mib = 1024 * 1024;

/** Each bucket includes its upper bound, so exactly 4 MB (which moderation accepts) isn't `over_4mb`. */
export const imageSizeBuckets = ["up_to_1mb", "1_to_2mb", "2_to_3mb", "3_to_4mb", "over_4mb"] as const;
export type ImageSizeBucket = (typeof imageSizeBuckets)[number];

export function imageSizeBucket(byteLength: number): ImageSizeBucket {
  if (byteLength <= mib) return "up_to_1mb";
  if (byteLength <= 2 * mib) return "1_to_2mb";
  if (byteLength <= 3 * mib) return "2_to_3mb";
  if (byteLength <= 4 * mib) return "3_to_4mb";
  return "over_4mb";
}

export const aiImageMetricSchema = z.strictObject({
  feature: z.enum(["magic_polish", "page_picture"]),
  size: z.enum(imageSizeBuckets),
  /** `withheld`: flagged, too big or otherwise not checked, or its use couldn't be logged. */
  outcome: z.enum(["released", "withheld"]),
});

export type AiImageMetric = z.infer<typeof aiImageMetricSchema>;

/**
 * The data point layout (docs/observability.md):
 *   index1  "ai.image_output"
 *   blob1   "ai.image_output"   blob2 APP_ENV   blob3 feature   blob4 size bucket   blob5 outcome
 *   double1 count (1)
 */
export function aiImageMetricPoint(metric: AiImageMetric, appEnv: string): { indexes: string[]; blobs: string[]; doubles: number[] } {
  return {
    indexes: ["ai.image_output"],
    blobs: ["ai.image_output", appEnv, metric.feature, metric.size, metric.outcome],
    doubles: [1],
  };
}

/**
 * Record one image output. Never throws: a metric must not fail a job. An
 * invalid metric or a failed write is logged as a warning.
 */
export function recordAiImageMetric(dataset: AnalyticsDataset | undefined, appEnv: string, metric: unknown, log: Logger): "recorded" | "no_dataset" | "invalid" | "failed" {
  const parsed = aiImageMetricSchema.safeParse(metric);
  if (!parsed.success) {
    log.log("warn", "ai.image_metric.invalid");
    return "invalid";
  }
  if (dataset === undefined) return "no_dataset";
  try {
    dataset.writeDataPoint(aiImageMetricPoint(parsed.data, appEnv));
    return "recorded";
  } catch (error) {
    log.log("warn", "ai.image_metric.write_failed", { error: errorName(error) });
    return "failed";
  }
}
