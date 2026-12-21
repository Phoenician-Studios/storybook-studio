// First-party analytics and scrubbed structured logs (SS-35).
// See docs/observability.md and this package's CLAUDE.md.
export { createLogger, formatLogLine, type Logger, type LogLevel, type LogSink } from "./log";
export { errorName, isSensitiveKey, REDACTED, scrubFields, scrubString, scrubValue, type ScrubbedFields, type ScrubbedValue } from "./scrub";
export {
  productEventNames,
  productEventSchema,
  recordProductEvent,
  toDataPoint,
  type AnalyticsContext,
  type AnalyticsDataset,
  type ProductEvent,
  type ProductEventName,
  type RecordResult,
} from "./analytics";
export { recordRetentionMetric, retentionMetricPoint, retentionMetricSchema, type RetentionMetric } from "./jobMetrics";
export {
  recordReviewMetric,
  reviewMetricCategories,
  reviewMetricPoint,
  reviewMetricSchema,
  reviewMetricSources,
  type ReviewMetric,
} from "./reviewMetrics";
export {
  marketingMetricPoint,
  marketingMetricSchema,
  pricingVariants,
  recordMarketingMetric,
  type MarketingMetric,
  type MarketingMetricName,
  type PricingVariant,
} from "./marketingMetrics";
export {
  aiImageMetricPoint,
  aiImageMetricSchema,
  imageSizeBucket,
  imageSizeBuckets,
  recordAiImageMetric,
  type AiImageMetric,
  type ImageSizeBucket,
} from "./aiImageMetrics";
