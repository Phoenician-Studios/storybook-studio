import { runJobBatch, type JobHandlers } from "./consumer";
import { handleAiJob } from "./handlers/ai-jobs";
import { handleDeadLetters } from "./handlers/dead-letter";
import { handlePrintRender } from "./handlers/print-render";
import { handleRetention } from "./handlers/retention";
import { handleVendorSubmit } from "./handlers/vendor-submit";
import { consoleLogger, type Logger } from "./log";
import { parseQueueName } from "./queues";
import type { CronEvent, Env, QueueBatch } from "./runtime";
import { runScheduled } from "./scheduled";

// Background jobs Worker (SS-33): consumes the print-render, vendor-submit,
// ai-jobs and retention queues and their dead-letter queues, and runs one
// hourly Cron Trigger (SS-177): the nightly retention sweep, the nightly
// database backup (SS-35) and the hourly ZIP clean-up (SS-166). Queue, retry
// and cron settings: queues.ts, wrangler.jsonc; the jobs: scheduled.ts.

export const handlers: JobHandlers = {
  "print-render": handlePrintRender,
  "vendor-submit": handleVendorSubmit,
  "ai-jobs": handleAiJob,
  retention: handleRetention,
};

export class UnknownQueueError extends Error {
  override name = "UnknownQueueError";
}

export async function dispatchBatch(batch: QueueBatch, env: Env, log: Logger, jobHandlers: JobHandlers = handlers): Promise<void> {
  const role = parseQueueName(batch.queue);
  if (role === null) {
    // Misconfigured consumer. Throwing retries the batch and, after the last
    // retry, dead-letters it, so nothing is dropped silently.
    log.log("error", "queue.unknown", { queue: batch.queue, messages: batch.messages.length, alert: true });
    throw new UnknownQueueError("Batch from a queue this Worker doesn't consume");
  }
  if (role.deadLetter) return handleDeadLetters(role.name, batch, log);
  switch (role.name) {
    case "print-render":
      return runJobBatch("print-render", batch, jobHandlers["print-render"], env, log);
    case "vendor-submit":
      return runJobBatch("vendor-submit", batch, jobHandlers["vendor-submit"], env, log);
    case "ai-jobs":
      return runJobBatch("ai-jobs", batch, jobHandlers["ai-jobs"], env, log);
    case "retention":
      return runJobBatch("retention", batch, jobHandlers.retention, env, log);
  }
}

// Workers needs a default export with the handlers.
export default {
  async queue(batch: QueueBatch, env: Env): Promise<void> {
    await dispatchBatch(batch, env, consoleLogger);
  },
  async scheduled(event: CronEvent, env: Env): Promise<void> {
    await runScheduled(event, env, consoleLogger);
  },
};
