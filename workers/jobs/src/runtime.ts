import type { BrowserBinding } from "./print/renderer";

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

/** An Analytics Engine binding (Workers `AnalyticsEngineDataset`). Matches `AnalyticsDataset` in @storybook-studio/observability. */
export interface AnalyticsDataset {
  writeDataPoint(point: { readonly indexes?: readonly string[]; readonly blobs?: readonly string[]; readonly doubles?: readonly number[] }): void;
}

/** The cron event passed to `scheduled()` (Workers `ScheduledController`). */
export interface CronEvent {
  readonly cron: string;
  readonly scheduledTime: number;
}

/** A D1 binding (Workers `D1Database`), opaque here: only @storybook-studio/db/access uses it. */
export interface D1Binding {
  prepare(query: string): unknown;
}

/** An R2 binding (Workers `R2Bucket`), as the backup uses it. Matches `BackupBucket` in @storybook-studio/db/access. */
export interface R2Binding {
  put(
    key: string,
    value: ReadableStream | ArrayBuffer,
    options: { readonly httpMetadata: { readonly contentType: string }; readonly customMetadata: Readonly<Record<string, string>> },
  ): Promise<object | null>;
  list(options: { readonly prefix: string; readonly cursor?: string; readonly limit?: number }): Promise<{
    readonly objects: readonly { readonly key: string; readonly uploaded: Date }[];
    readonly truncated: boolean;
    readonly cursor?: string;
  }>;
  delete(keys: string | string[]): Promise<void>;
}

/** The media bucket (Workers `R2Bucket`), as the media purge uses it. Matches `MediaBucket` in @storybook-studio/db/access. */
export interface MediaR2Binding {
  get(key: string): Promise<{ readonly body: ReadableStream; readonly size: number } | null>;
  put(
    key: string,
    value: ArrayBuffer,
    options: { readonly httpMetadata: { readonly contentType: string }; readonly onlyIf: { readonly etagDoesNotMatch: "*" } },
  ): Promise<object | null>;
  delete(keys: string | string[]): Promise<void>;
}

/** A book's live editing room, as the retention job calls it (the BookRoom Durable Object's RPC methods, SS-121). */
export interface BookRoomStub {
  wipe(): Promise<void>;
  removePages(pageIds: readonly string[]): Promise<void>;
}

/** The BOOK_ROOM Durable Object namespace (workers/book-room), one object per book. */
export interface BookRoomNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): BookRoomStub;
}

/**
 * The Worker's bindings (wrangler.jsonc). DB, BACKUPS and MEDIA are passed straight
 * to @storybook-studio/db/access, never queried here (CLAUDE.md).
 */
export interface Env {
  readonly APP_ENV: string;
  /** Producer for the retention queue, used by the nightly cron. */
  readonly RETENTION_QUEUE: QueueProducer;
  /** The environment's D1 database (for the backup's policy check and audit log). */
  readonly DB: D1Binding;
  /** The environment's private backups bucket (SS-35). */
  readonly BACKUPS: R2Binding;
  /** The environment's private media bucket (the web app's), for deleting the objects of deleted rows (SS-66). */
  readonly MEDIA: MediaR2Binding;
  /** The live editing rooms (SS-121), for wiping deleted books' rooms. Passed to @storybook-studio/db/access/book-room. */
  readonly BOOK_ROOM: BookRoomNamespace;
  /**
   * Workers Analytics Engine dataset for the retention sweep's per-rule counts
   * (SS-115, no IDs). Optional: local runs and tests have none.
   */
  readonly RETENTION_METRICS?: AnalyticsDataset;
  /** Size buckets of the image model's outputs (SS-202), no IDs. Optional: tests and local runs may have none. */
  readonly AI_METRICS?: AnalyticsDataset;
  /**
   * Browser Rendering (SS-97), for the print renderer (src/print/renderer.ts).
   * Optional: local runs and tests have none, and the print job then retries
   * and dead-letters rather than print without it.
   */
  readonly BROWSER?: BrowserBinding;
  /** The environment's D1 database ID, for the export API (public: it's in wrangler.jsonc). */
  readonly D1_DATABASE_ID?: string;
  /** Account ID, passed at deploy time (`--var`), never committed. */
  readonly CF_ACCOUNT_ID?: string;
  /** Secret: an API token with Account → D1 → Edit, set with `wrangler secret put`. */
  readonly D1_EXPORT_API_TOKEN?: string;
  /** The environment's AI Gateway (SS-34), a var in wrangler.jsonc. Its old log entries are deleted nightly (SS-168). */
  readonly AI_GATEWAY_ID?: string;
  /**
   * Magic Polish (SS-83, the ai-jobs queue): the AI client's provider lists,
   * vars in wrangler.jsonc (packages/ai config.ts). AI_DEMO_PROVIDERS is read
   * in dev and staging only (SS-199).
   */
  readonly AI_ENABLED_PROVIDERS?: string;
  readonly AI_DEMO_PROVIDERS?: string;
  /** Secrets (SS-83): the gateway's account ID and authentication token, as on the web app. Unset: every AI call is refused. */
  readonly AI_GATEWAY_ACCOUNT_ID?: string;
  readonly AI_GATEWAY_TOKEN?: string;
  /**
   * Secret (SS-168): an API token with Account → AI Gateway → Edit only, on
   * this account, set with `wrangler secret put`. Until it is set, the
   * nightly AI Gateway log deletion fails and alerts.
   */
  readonly AI_GATEWAY_LOGS_TOKEN?: string;
  /** Secret (SS-170): the Plunk secret key (`sk_…`) for this environment's Plunk project. Unset: no email. See docs/email.md. */
  readonly PLUNK_SECRET_KEY?: string;
  /** Secret (SS-170): the sender address, on a domain verified in Plunk. Set with PLUNK_SECRET_KEY, never alone. */
  readonly EMAIL_FROM?: string;
  /**
   * The Cloudflare Flagship binding (SS-169), read by flagsFor (src/flags.ts).
   * One Flagship app per environment (docs/feature-flags.md). Where it's
   * missing, every flag is off.
   */
  readonly FLAGS?: unknown;
  /** Secret (SS-36): the key for the opaque family flag key. Unset: every flag is off. */
  readonly FLAG_CONTEXT_SECRET?: string;
}
