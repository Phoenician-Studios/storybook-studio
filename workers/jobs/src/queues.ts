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

/**
 * The one Cron Trigger this Worker runs (UTC): every hour at minute 17
 * (SS-177). The Workers Free plan allows 5 Cron Triggers per account and
 * each environment's jobs Worker needs its own, so the nightly jobs share
 * this hourly trigger and run in their hour (`cronTasksAt`).
 */
export const hourlyCron = "17 * * * *";

/** The hour (UTC) of the nightly retention sweep: 08:17 UTC is the small hours in the US. */
export const retentionHourUtc = 8;

/**
 * The hour (UTC) of the nightly database backup (SS-35): the hour after the
 * retention sweep, so that night's deletions are not copied into the new
 * export.
 */
export const backupHourUtc = 9;

/**
 * The hour (UTC) of the nightly deletion of AI Gateway request logs older
 * than 30 days (SS-168): after the retention sweep and the backup, in an
 * hour of its own, so neither can delay it.
 */
export const aiGatewayLogsHourUtc = 10;

/** Every cron this Worker runs, in wrangler.jsonc order. */
export const crons = [hourlyCron] as const;

/** A job the hourly trigger runs. */
export type CronTask = "retention" | "backup" | "data-exports" | "ai-gateway-logs";

/**
 * The jobs one run of the hourly trigger does, in order. The retention sweep
 * and the backup run once a day, in their hour. The clean-up of the parents'
 * download ZIPs (SS-166) runs every hour: the nightly sweep alone would let a
 * ZIP made just after it live almost two days, past the posted 24 hours.
 * Matches `retentionPeriods.dataExportSweepHours`. The clean-up runs first:
 * the backup can take minutes (its export polls for up to ten), and a slow
 * backup must not push the clean-up past the hour.
 */
export function cronTasksAt(scheduledTime: number): readonly CronTask[] {
  const hour = new Date(scheduledTime).getUTCHours();
  const tasks: CronTask[] = ["data-exports"];
  if (hour === retentionHourUtc) tasks.push("retention");
  if (hour === backupHourUtc) tasks.push("backup");
  if (hour === aiGatewayLogsHourUtc) tasks.push("ai-gateway-logs");
  return tasks;
}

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
