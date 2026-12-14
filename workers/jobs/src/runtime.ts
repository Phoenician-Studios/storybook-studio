// The parts of the Workers runtime API this Worker uses, typed structurally.
// Declaring them here (instead of pulling in @cloudflare/workers-types as
// globals) keeps the Node types used by the tests free of clashes, and lets
// tests pass plain objects as batches, messages and queues.

export interface RetryOptions {
  readonly delaySeconds?: number;
}

/** One queue message (Workers `Message<unknown>`). */
export interface QueueMessage {
  readonly id: string;
  readonly timestamp: Date;
  readonly body: unknown;
  /** Delivery attempts so far, starting at 1. */
  readonly attempts: number;
  ack(): void;
  retry(options?: RetryOptions): void;
}

/** A batch delivered to the `queue()` handler (Workers `MessageBatch<unknown>`). */
export interface QueueBatch {
  /** The name of the queue the batch came from. */
  readonly queue: string;
  readonly messages: readonly QueueMessage[];
}

/** A queue producer binding (Workers `Queue<unknown>`). */
export interface QueueProducer {
  send(body: unknown, options?: { readonly delaySeconds?: number }): Promise<void>;
}

/** The cron event passed to `scheduled()` (Workers `ScheduledController`). */
export interface CronEvent {
  readonly cron: string;
  readonly scheduledTime: number;
}

/** The Worker's bindings (wrangler.jsonc). No D1 or R2 yet: see CLAUDE.md. */
export interface Env {
  readonly APP_ENV: string;
  /** Producer for the retention queue, used by the nightly cron. */
  readonly RETENTION_QUEUE: QueueProducer;
}
