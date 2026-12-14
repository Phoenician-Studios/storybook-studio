// The background-job queues (SS-33): the single source of truth for their
// names, retry settings and dead-letter queues. wrangler.jsonc (this Worker's
// consumers, apps/web's producers) must match it; test/wrangler-config.test.ts
// fails the build when they drift.
//
// Each environment has its own queues: storybook-studio-<env>-<name> and the
// dead-letter queue storybook-studio-<env>-<name>-dlq. They were created in
// the Cloudflare account for dev, staging and production; local runs use
// Miniflare's in-memory queues under the "local" name.

export const environments = ["local", "dev", "staging", "production"] as const;
export type Environment = (typeof environments)[number];

export const queueNames = ["print-render", "vendor-submit", "ai-jobs", "retention"] as const;
export type QueueName = (typeof queueNames)[number];

export interface QueueSettings {
  /** Producer binding name in the Workers that send to this queue. */
  readonly producerBinding: string;
  /** Messages per batch handed to the consumer. */
  readonly maxBatchSize: number;
  /** Seconds to wait for a full batch. */
  readonly maxBatchTimeout: number;
  /** Retries after the first attempt; then the message moves to the DLQ. */
  readonly maxRetries: number;
  /** Base retry delay in seconds; the consumer backs off exponentially from it. */
  readonly retryDelaySeconds: number;
  /** Upper bound on concurrent consumer invocations. */
  readonly maxConcurrency: number;
}

export const queueSettings: Readonly<Record<QueueName, QueueSettings>> = {
  // Browser Rendering is slow and rate-limited: one book at a time per batch.
  "print-render": { producerBinding: "PRINT_RENDER_QUEUE", maxBatchSize: 1, maxBatchTimeout: 5, maxRetries: 3, retryDelaySeconds: 60, maxConcurrency: 2 },
  // POD vendor APIs have outages: more retries, longer waits.
  "vendor-submit": { producerBinding: "VENDOR_SUBMIT_QUEUE", maxBatchSize: 5, maxBatchTimeout: 5, maxRetries: 5, retryDelaySeconds: 300, maxConcurrency: 2 },
  // A child is waiting on the result: few, short retries.
  "ai-jobs": { producerBinding: "AI_JOBS_QUEUE", maxBatchSize: 5, maxBatchTimeout: 2, maxRetries: 2, retryDelaySeconds: 30, maxConcurrency: 5 },
  // Deletion must not be skipped: retry, then alert through the DLQ.
  retention: { producerBinding: "RETENTION_QUEUE", maxBatchSize: 1, maxBatchTimeout: 5, maxRetries: 3, retryDelaySeconds: 600, maxConcurrency: 1 },
};

/** Consumer settings for every dead-letter queue: the alerting consumer. */
export const deadLetterSettings = { maxBatchSize: 10, maxBatchTimeout: 30, maxRetries: 3, retryDelaySeconds: 60, maxConcurrency: 1 } as const;

/** Longest delay Cloudflare Queues accepts for a retry (12 hours). */
export const maxRetryDelaySeconds = 43_200;

/** The nightly retention cron (UTC). 08:17 UTC is the small hours in the US. */
export const retentionCron = "17 8 * * *";

/**
 * The nightly database backup (UTC, SS-35). After the retention sweep, so
 * that night's deletions are not copied into the new export.
 */
export const backupCron = "41 9 * * *";

/**
 * The hourly clean-up of the parents' download ZIPs (UTC, SS-166): the
 * nightly sweep alone would let a ZIP made just after it live almost two
 * days, past the posted 24 hours. Every hour, minute 53 (away from the other
 * crons). Matches `retentionPeriods.dataExportSweepHours`.
 */
export const dataExportCron = "53 * * * *";

/** Every cron this Worker runs, in wrangler.jsonc order. */
export const crons = [retentionCron, backupCron, dataExportCron] as const;

export function queueName(env: Environment, name: QueueName): string {
  return `storybook-studio-${env}-${name}`;
}

export function deadLetterQueueName(env: Environment, name: QueueName): string {
  return `${queueName(env, name)}-dlq`;
}

export type QueueRole = { readonly name: QueueName; readonly deadLetter: boolean };

/** Which job queue (and whether its DLQ) a delivered batch came from, or null. */
export function parseQueueName(fullName: string): QueueRole | null {
  for (const env of environments) {
    for (const name of queueNames) {
      if (fullName === queueName(env, name)) return { name, deadLetter: false };
      if (fullName === deadLetterQueueName(env, name)) return { name, deadLetter: true };
    }
  }
  return null;
}

/**
 * Delay before the next attempt: the base delay doubled per earlier attempt,
 * capped at the Queues maximum. `attempts` is the attempt that just failed (1+).
 */
export function retryDelay(settings: QueueSettings, attempts: number): number {
  const exponent = Math.max(0, attempts - 1);
  return Math.min(settings.retryDelaySeconds * 2 ** exponent, maxRetryDelaySeconds);
}
