import type { LogFields, Logger, LogLevel } from "../src/log";
import type { Env, QueueBatch, QueueMessage, QueueProducer, RetryOptions } from "../src/runtime";

// Test doubles for the Workers runtime. Synthetic IDs only (CLAUDE.md).

export interface FakeMessage extends QueueMessage {
  acked: boolean;
  retried: RetryOptions | null;
}

export function message(body: unknown, attempts = 1, id = "msg-1"): FakeMessage {
  const m: FakeMessage = {
    id,
    timestamp: new Date("2026-12-01T00:00:00.000Z"),
    body,
    attempts,
    acked: false,
    retried: null,
    ack() {
      m.acked = true;
    },
    retry(options = {}) {
      m.retried = options;
    },
  };
  return m;
}

export function batch(queue: string, messages: FakeMessage[]): QueueBatch {
  return { queue, messages };
}

export interface LogEntry {
  readonly level: LogLevel;
  readonly event: string;
  readonly fields: LogFields;
}

export function memoryLogger(): Logger & { entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  return {
    entries,
    log(level, event, fields = {}) {
      entries.push({ level, event, fields });
    },
  };
}

export function fakeQueue(): QueueProducer & { sent: unknown[] } {
  const sent: unknown[] = [];
  return {
    sent,
    async send(body) {
      sent.push(body);
    },
  };
}

/** A binding that fails the test if anything touches it. */
function untouchable(name: string): never {
  return new Proxy({}, {
    get(_t, prop) {
      throw new Error(`${name}.${String(prop)} used in a test that shouldn't touch it`);
    },
  }) as never;
}

export function env(retentionQueue: QueueProducer = fakeQueue()): Env {
  return { APP_ENV: "local", RETENTION_QUEUE: retentionQueue, DB: untouchable("DB"), BACKUPS: untouchable("BACKUPS"), MEDIA: untouchable("MEDIA"), BOOK_ROOM: untouchable("BOOK_ROOM") };
}

export const ids = {
  job: "8a6e0f3c-2b1d-4c5e-9f7a-1b2c3d4e5f60",
  printJob: "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d",
  aiRequest: "5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a",
};

export const enqueuedAt = "2026-12-01T08:17:00.000Z";

export function printRenderBody(): Record<string, unknown> {
  return { v: 1, jobId: ids.job, enqueuedAt, kind: "print-render.render", printJobId: ids.printJob };
}

export function retentionBody(): Record<string, unknown> {
  return { v: 1, jobId: ids.job, enqueuedAt, kind: "retention.sweep", scheduledTime: enqueuedAt };
}
