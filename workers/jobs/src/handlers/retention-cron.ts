import type { Logger } from "../log";
import type { RetentionJob } from "../messages";
import { retentionCron } from "../queues";
import type { CronEvent, Env } from "../runtime";

// Cron Trigger handler (SS-33). The nightly cron doesn't delete anything
// itself: it enqueues one retention sweep, so the work gets the queue's
// retries and dead-letter alert. If the send fails the invocation throws,
// which Workers Issues reports as a failed scheduled run.

export class UnknownCronError extends Error {
  override name = "UnknownCronError";
}

export async function handleCron(event: CronEvent, env: Env, log: Logger): Promise<void> {
  if (event.cron !== retentionCron) {
    log.log("error", "cron.unknown", { cron: event.cron, alert: true });
    throw new UnknownCronError("No handler for this cron schedule");
  }
  const job: RetentionJob = {
    v: 1,
    jobId: crypto.randomUUID(),
    enqueuedAt: new Date().toISOString(),
    kind: "retention.sweep",
    scheduledTime: new Date(event.scheduledTime).toISOString(),
  };
  await env.RETENTION_QUEUE.send(job);
  log.log("info", "retention.sweep.enqueued", { jobId: job.jobId, scheduledTime: job.scheduledTime });
}
