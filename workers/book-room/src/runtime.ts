// The parts of the Workers runtime the room uses, typed structurally (as
// workers/jobs does), so the Node types used by the tests don't clash with
// @cloudflare/workers-types globals.

import type { SqlRunner } from "./core/store";

/** A server-side WebSocket accepted with the Hibernation API. */
export interface HibernatableWebSocket {
  send(data: string | ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

export interface DurableObjectStateLike {
  acceptWebSocket(ws: HibernatableWebSocket, tags?: string[]): void;
  getWebSockets(tag?: string): HibernatableWebSocket[];
  setWebSocketAutoResponse(pair: unknown): void;
  waitUntil(promise: Promise<unknown>): void;
  readonly storage: {
    readonly sql: SqlRunner;
    getAlarm(): Promise<number | null>;
    setAlarm(scheduledTime: number): Promise<void>;
    deleteAlarm(): Promise<void>;
    deleteAll(): Promise<void>;
  };
}

/** A D1 binding, opaque here: only @storybook-studio/db/access uses it. */
export interface D1Binding {
  prepare(query: string): unknown;
}

export interface Env {
  readonly DB: D1Binding;
  readonly APP_ENV?: string;
}
