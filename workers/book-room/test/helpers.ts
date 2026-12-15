import { DatabaseSync } from "node:sqlite";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import type { BookRoomAccess, BookRoomTicket } from "@storybook-studio/db/access/book-room";
import { BookRoomClient, type BookRoomState, type RoomWebSocket } from "../src/client";
import { RoomCore, type ConnectionState, type RoomAccess, type RoomHost, type RoomLogger, type RoomSocket } from "../src/core/room";
import { RoomStore, type SqlRunner, type SqlValue } from "../src/core/store";

// Test doubles for the room: node:sqlite in place of the Durable Object's
// SQLite, an in-memory wire between BookRoomClient and RoomCore that delivers
// messages only when drained (so tests decide what is concurrent), and a
// manual clock and timers. Synthetic IDs only.

export function sqlite(): SqlRunner & { db: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  return {
    db,
    exec(query: string, ...bindings: SqlValue[]) {
      const params = bindings.map((b) => (b instanceof ArrayBuffer ? new Uint8Array(b) : b)) as (string | number | null | Uint8Array)[];
      const rows = db.prepare(query).all(...params) as Record<string, SqlValue>[];
      return { toArray: () => rows };
    },
  };
}

export const bookId = "book-synthetic-1";
export const pageChild = "page-child-1";
export const pageParent = "page-parent-1";

export function parentTicket(id = "parent-a", sessionId = `session-${id}`): BookRoomTicket {
  return { sessionId, actor: { kind: "parent", parentUserId: id, familyId: "fam-a", grownUpPinVerified: false } };
}

export function childTicket(id = "child-a"): BookRoomTicket {
  return { sessionId: `session-kid-${id}`, actor: { kind: "child", childProfileId: id, familyId: "fam-a", parentUserId: "parent-a" } };
}

export function accessFor(editable: readonly string[], texts: Readonly<Record<string, string>> = {}): BookRoomAccess {
  return {
    canEdit: editable.length > 0,
    pages: [pageChild, pageParent].map((id) => ({ id, text: texts[id] ?? "", editable: editable.includes(id) })),
  };
}

export class Clock {
  t = Date.parse("2026-12-14T10:00:00.000Z");
  now = () => this.t;
}

export interface Logged {
  level: string;
  event: string;
  fields?: Readonly<Record<string, unknown>>;
}

/** One room (its storage, host and core), and devices that connect to it. */
export class TestRoom {
  readonly sql = sqlite();
  readonly clock = new Clock();
  readonly open = new Set<ServerSocket>();
  readonly timers: (() => Promise<void>)[] = [];
  readonly queue: (() => Promise<void> | void)[] = [];
  readonly logs: Logged[] = [];
  readonly writeBacks: { ticket: BookRoomTicket; pageId: string; text: string }[] = [];
  alarm: number | null = null;
  failWriteBacks = false;
  /** While set, write-backs wait for it (a slow D1). */
  writeBackGate: Promise<void> | null = null;
  /** While set, access checks read D1 now and answer when it resolves. */
  checkGate: Promise<void> | null = null;
  wiped = 0;
  /** What `access.check` answers for a ticket's session (or throws). */
  checks = new Map<string, () => BookRoomAccess>();
  core: RoomCore;

  readonly access: RoomAccess = {
    check: async (ticket) => {
      const answer = this.checks.get(ticket.sessionId);
      if (this.checkGate !== null) {
        // A slow D1 read: the answer is taken now, returned later.
        const taken = answer?.();
        await this.checkGate;
        if (taken === undefined) throw new Error("no answer");
        return taken;
      }
      if (answer === undefined) throw new Error("no answer");
      return answer();
    },
    writeBack: async (ticket, pageId, text) => {
      if (this.failWriteBacks) throw new Error("synthetic d1 outage");
      if (this.writeBackGate !== null) {
        // Holds only the write-back that is running when the gate is set.
        const gate = this.writeBackGate;
        this.writeBackGate = null;
        await gate;
      }
      this.writeBacks.push({ ticket, pageId, text });
    },
  };

  readonly host: RoomHost = {
    sockets: () => [...this.open],
    now: () => this.clock.now(),
    later: (fn) => {
      this.timers.push(fn);
    },
    getAlarm: async () => this.alarm,
    setAlarm: async (at) => {
      this.alarm = at;
    },
    deleteAlarm: async () => {
      this.alarm = null;
    },
    wipeStorage: async () => {
      this.wiped++;
      for (const table of ["meta", "doc_state", "doc_update", "snapshot", "page_sync", "client_owner"]) this.sql.exec(`DROP TABLE IF EXISTS ${table}`);
    },
  };

  readonly log: RoomLogger = { log: (level, event, fields) => this.logs.push({ level, event, fields }) };

  constructor() {
    this.core = this.newCore();
  }

  newCore(): RoomCore {
    return new RoomCore(
      new RoomStore(this.sql),
      this.access,
      this.host,
      {
        isSessionEnded: (error) => error instanceof Error && error.name === "BookRoomSessionEndedError",
        denyReason: (error) => (error instanceof Error && error.name === "AccessDeniedError" ? (error as Error & { reason: string }).reason : null),
      },
      this.log,
    );
  }

  /** Simulate hibernation: a new core on the same storage and sockets, the document reloaded from storage. */
  hibernate(): void {
    this.core = this.newCore();
  }

  get store(): RoomStore {
    return new RoomStore(this.sql);
  }

  async drain(): Promise<void> {
    while (this.queue.length > 0) await this.queue.shift()?.();
  }

  async runTimers(): Promise<void> {
    while (this.timers.length > 0) await this.timers.shift()?.();
  }

  device(ticket: BookRoomTicket, access: BookRoomAccess, doc: Y.Doc = new Y.Doc({ gc: false })): Device {
    this.checks.set(ticket.sessionId, () => access);
    return new Device(this, ticket, access, doc);
  }
}

export class ServerSocket implements RoomSocket {
  state: ConnectionState | null = null;
  closedWith: number | null = null;
  constructor(
    private readonly room: TestRoom,
    readonly client: FakeClientSocket,
  ) {}
  send(data: string | Uint8Array): void {
    const copy = typeof data === "string" ? data : new Uint8Array(data);
    this.room.queue.push(() => this.client.onmessage?.({ data: copy }));
  }
  close(code: number): void {
    this.state = null;
    this.closedWith = code;
    this.room.open.delete(this);
    this.room.queue.push(() => {
      this.client.readyState = 3;
      this.client.onclose?.({ code });
    });
  }
  getState(): ConnectionState | null {
    return this.state;
  }
  setState(state: ConnectionState): void {
    this.state = state;
  }
}

export class FakeClientSocket implements RoomWebSocket {
  binaryType = "blob";
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: ((event: { readonly code: number }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  server: ServerSocket;
  constructor(private readonly room: TestRoom) {
    this.server = new ServerSocket(room, this);
  }
  send(data: string | Uint8Array): void {
    const copy = typeof data === "string" ? data : new Uint8Array(data);
    this.room.queue.push(() => (this.server.state === null ? undefined : this.room.core.message(this.server, copy)));
  }
  close(code = 1000): void {
    this.readyState = 3;
    const server = this.server;
    this.room.queue.push(async () => {
      this.room.open.delete(server);
      if (server.state !== null) await this.room.core.closed(server);
      server.state = null;
    });
    this.onclose?.({ code });
  }
}

export class Device {
  readonly client: BookRoomClient;
  socket: FakeClientSocket | null = null;
  states: BookRoomState[] = [];
  readonly retries: (() => void)[] = [];

  constructor(
    private readonly room: TestRoom,
    readonly ticket: BookRoomTicket,
    readonly access: BookRoomAccess,
    readonly doc: Y.Doc,
  ) {
    this.client = new BookRoomClient({
      url: `wss://app.example.test/api/books/${bookId}/room`,
      doc,
      createSocket: () => {
        const socket = new FakeClientSocket(room);
        this.socket = socket;
        room.queue.push(async () => {
          const current = room.checks.get(ticket.sessionId);
          await room.core.connect(socket.server, bookId, ticket, current ? current() : access, room.core.currentWriteEpoch());
          if (socket.server.state === null) return;
          room.open.add(socket.server);
          socket.readyState = 1;
          socket.onopen?.({});
        });
        return socket;
      },
      onChange: (state) => this.states.push(state),
      pingMs: 30_000,
      // Reconnect timers only; keepalive pings (30 s) aren't simulated.
      setTimer: (fn, ms) => {
        if (ms !== 30_000) this.retries.push(fn);
        return this.retries.length;
      },
      clearTimer: () => undefined,
    });
  }

  connect(): void {
    this.client.connect();
  }

  text(pageId: string): string {
    return this.doc
      .getXmlFragment(`page:${pageId}`)
      .toArray()
      .map((p) => (p instanceof Y.XmlElement ? p.toArray().map((t) => (t instanceof Y.XmlText ? t.toString() : "")).join("") : ""))
      .join("\n");
  }

  /** Type at the end of a page's first paragraph, as TipTap would (adding the paragraph if there is none). */
  type(pageId: string, words: string): void {
    const fragment = this.doc.getXmlFragment(`page:${pageId}`);
    this.doc.transact(() => {
      let paragraph = fragment.get(0);
      if (!(paragraph instanceof Y.XmlElement)) {
        paragraph = new Y.XmlElement("paragraph");
        fragment.insert(0, [paragraph]);
      }
      let text = (paragraph as Y.XmlElement).get(0);
      if (!(text instanceof Y.XmlText)) {
        text = new Y.XmlText();
        (paragraph as Y.XmlElement).insert(0, [text]);
      }
      (text as Y.XmlText).insert((text as Y.XmlText).length, words);
    });
  }
}

/** A hand-encoded update (v1) holding only a GC struct of `len` clocks for `client` from `clock`. */
export function gcUpdate(client: number, clock: number, len: number): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 1); // one client
  encoding.writeVarUint(encoder, 1); // one struct
  encoding.writeVarUint(encoder, client);
  encoding.writeVarUint(encoder, clock);
  encoding.writeUint8(encoder, 0); // GC
  encoding.writeVarUint(encoder, len);
  encoding.writeVarUint(encoder, 0); // empty delete set
  const update = encoding.toUint8Array(encoder);
  const [struct] = Y.decodeUpdate(update).structs;
  if (!(struct instanceof Y.GC)) throw new Error("not a GC update");
  return update;
}


/**
 * A hand-encoded update (v1) holding one string item for `client` at `clock`,
 * whose origin (left neighbour) is `origin`, with no parent of its own: Yjs
 * takes the parent from the origin.
 */
export function forgeBeside(client: number, clock: number, origin: Y.ID, text: string): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 1); // one client
  encoding.writeVarUint(encoder, 1); // one struct
  encoding.writeVarUint(encoder, client);
  encoding.writeVarUint(encoder, clock);
  encoding.writeUint8(encoder, 4 | 0x80); // ContentString, has origin
  encoding.writeVarUint(encoder, origin.client);
  encoding.writeVarUint(encoder, origin.clock);
  encoding.writeVarString(encoder, text);
  encoding.writeVarUint(encoder, 0); // empty delete set
  const update = encoding.toUint8Array(encoder);
  const [struct] = Y.decodeUpdate(update).structs;
  if (!(struct instanceof Y.Item) || struct.origin === null) throw new Error("not an item with an origin");
  return update;
}
