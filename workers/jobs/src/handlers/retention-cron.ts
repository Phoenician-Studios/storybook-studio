import type { Logger } from "../log";
import type { RetentionJob } from "../messages";
import type { CronEvent, Env } from "../runtime";

// The nightly retention job (SS-33), run by the hourly trigger in its hour
// (src/scheduled.ts). It doesn't delete anything itself: it enqueues one
// retention sweep, so the work gets the queue's retries and dead-letter
// alert. If the send fails the invocation throws, which Workers Issues
// reports as a failed scheduled run.

export async function handleCron(event: CronEvent, env: Env, log: Logger): Promise<void> {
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
