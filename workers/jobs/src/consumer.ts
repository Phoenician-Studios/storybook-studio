import { issuePaths, jobLogFields, jobSchemas, type JobFor } from "./messages";
import { errorName, type Logger } from "./log";
import { queueSettings, retryDelay, type QueueName } from "./queues";
import type { Env, QueueBatch } from "./runtime";

// Runs one batch from a job queue: validate each message, run its handler,
// then ack it or retry it with exponential backoff. Messages are acked or
// retried one by one, so one failure doesn't redeliver the whole batch.
// After `maxRetries` retries Cloudflare moves the message to the queue's DLQ,
// where handlers/dead-letter.ts raises the alert.

export interface JobContext {
  readonly env: Env;
  readonly log: Logger;
  /** Delivery attempt, starting at 1. Handlers must be idempotent. */
  readonly attempt: number;
}

export type JobHandler<Q extends QueueName> = (job: JobFor<Q>, ctx: JobContext) => Promise<void>;

export type JobHandlers = { readonly [Q in QueueName]: JobHandler<Q> };

export async function runJobBatch<Q extends QueueName>(
  name: Q,
  batch: QueueBatch,
  handler: JobHandler<Q>,
  env: Env,
  log: Logger,
): Promise<void> {
  const settings = queueSettings[name];
  const schema = jobSchemas[name];
  for (const message of batch.messages) {
    const base = { queue: batch.queue, messageId: message.id, attempt: message.attempts };
    const parsed = schema.safeParse(message.body);
    if (!parsed.success) {
      // Can never succeed: don't retry it. Logged at error level, so Workers
      // Issues alerts on it like a dead letter. The body itself isn't logged.
      log.log("error", "job.rejected", { ...base, alert: true, reason: "invalid_message", issues: issuePaths(parsed.error) });
      message.ack();
      continue;
    }
    const job = parsed.data as JobFor<Q>;
    try {
      await handler(job, { env, log, attempt: message.attempts });
      message.ack();
      log.log("info", "job.completed", { ...base, job: jobLogFields(job) });
    } catch (error) {
      const delaySeconds = retryDelay(settings, message.attempts);
      const final = message.attempts > settings.maxRetries;
      message.retry({ delaySeconds });
      log.log("warn", final ? "job.failed_to_dead_letter" : "job.retry", {
        ...base,
        job: jobLogFields(job),
        error: errorName(error),
        delaySeconds,
      });
    }
  }
}
