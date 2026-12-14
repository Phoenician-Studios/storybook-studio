import { issuePaths, jobLogFields, jobSchemas } from "../messages";
import type { Logger } from "../log";
import type { QueueName } from "../queues";
import type { QueueBatch } from "../runtime";

// Dead-letter alerting (SS-33). Every job queue has a DLQ; a message lands
// there after its last retry. This consumer turns each arrival into an
// error-level `job.dead_lettered` log, which Workers Issues detects and its
// automation sends on (docs/background-jobs.md), then acknowledges it.
//
// The log line is the record for redriving: it holds the job envelope, which
// by schema is IDs only (messages.ts). An envelope that doesn't validate is
// not logged, only where it failed.

export async function handleDeadLetters(name: QueueName, batch: QueueBatch, log: Logger): Promise<void> {
  const schema = jobSchemas[name];
  for (const message of batch.messages) {
    const parsed = schema.safeParse(message.body);
    log.log("error", "job.dead_lettered", {
      alert: true,
      sourceQueue: name,
      queue: batch.queue,
      messageId: message.id,
      attempts: message.attempts,
      firstEnqueuedAt: message.timestamp.toISOString(),
      valid: parsed.success,
      ...(parsed.success ? { job: jobLogFields(parsed.data) } : { issues: issuePaths(parsed.error) }),
    });
    message.ack();
  }
}
