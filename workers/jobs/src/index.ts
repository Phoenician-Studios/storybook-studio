import { runJobBatch, type JobHandlers } from "./consumer";
import { handleAiJob } from "./handlers/ai-jobs";
import { handleBackupCron } from "./handlers/backup-cron";
import { handleDataExportCron } from "./handlers/data-export-cron";
import { handleDeadLetters } from "./handlers/dead-letter";
import { handlePrintRender } from "./handlers/print-render";
import { handleRetention } from "./handlers/retention";
import { handleCron } from "./handlers/retention-cron";
import { handleVendorSubmit } from "./handlers/vendor-submit";
import { consoleLogger, type Logger } from "./log";
import { backupCron, dataExportCron, parseQueueName } from "./queues";
import type { CronEvent, Env, QueueBatch } from "./runtime";

// Background jobs Worker (SS-33): consumes the print-render, vendor-submit,
// ai-jobs and retention queues and their dead-letter queues, and runs the
// nightly retention cron, and the nightly database backup (SS-35). Queue,
// retry and cron settings: queues.ts, wrangler.jsonc.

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
    if (event.cron === backupCron) return handleBackupCron(event, env, consoleLogger);
    if (event.cron === dataExportCron) return handleDataExportCron(event, env, consoleLogger);
    // The retention cron; anything else is logged and thrown as cron.unknown.
    await handleCron(event, env, consoleLogger);
  },
};
