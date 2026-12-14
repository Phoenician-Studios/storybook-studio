import { DurableObject } from "cloudflare:workers";
import { AccessDeniedError, createDatabase, type D1Client, type Database } from "@storybook-studio/db/access";
import {
  BookRoomSessionEndedError,
  checkBookRoomAccess,
  writeBackPageText,
  type BookRoomTicket,
} from "@storybook-studio/db/access/book-room";
import { createLogger } from "@storybook-studio/observability";
import { z } from "zod";
import { pageIdSchema } from "./core/protocol";
import { RoomCore, type ConnectionState, type RoomLogger, type RoomSocket } from "./core/room";
import { RoomStore } from "./core/store";
import type { DurableObjectStateLike, Env, HibernatableWebSocket } from "./runtime";

// The Durable Object: one per book (`idFromName(bookId)`), holding the book's
// Yjs document in its own SQLite storage (SS-121). Only reachable through the
// BOOK_ROOM binding: this Worker has no route and workers.dev is off. The web
// app's Worker checks the session cookie and `bookRoom.join` first, then
// forwards the WebSocket upgrade here with a ticket (the session's ID and the
// actor it resolved to) in internal headers. The room checks the ticket again
// through the data-access layer before it accepts the socket, and every
// minute after (see core/room.ts).

/** Internal headers from the web app's Worker. Never accepted from a client: this Worker isn't routed. */
export const roomHeaders = { ticket: "x-book-room-ticket", book: "x-book-room-book" } as const;

const idSchema = z.string().min(1).max(64);

/** The ticket, validated at the boundary (zod) like every Durable Object message. */
export const ticketSchema = z.strictObject({
  sessionId: z.string().min(1).max(128),
  actor: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("parent"), parentUserId: idSchema, familyId: idSchema, grownUpPinVerified: z.boolean() }),
    z.strictObject({ kind: z.literal("child"), childProfileId: idSchema, familyId: idSchema, parentUserId: idSchema }),
  ]),
});

const removePagesInput = z.array(pageIdSchema).min(1).max(1000);

const logger: RoomLogger = createLogger(console, { worker: "book-room" });

function parseTicket(raw: string | null): BookRoomTicket | null {
  if (raw === null || raw.length > 2048) return null;
  try {
    const parsed = ticketSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export class BookRoom extends DurableObject<Env> {
  private core: RoomCore | null = null;
  /** Set by `wipe`: sockets closing after it must not create storage again. */
  private wiped = false;
  private readonly wrapped = new WeakMap<HibernatableWebSocket, RoomSocket>();

  constructor(ctx: DurableObjectStateLike, env: Env) {
    super(ctx, env);
    // Keepalive pings are answered by the runtime without waking the object.
    const Pair = (globalThis as { WebSocketRequestResponsePair?: new (request: string, response: string) => unknown }).WebSocketRequestResponsePair;
    if (Pair !== undefined) ctx.setWebSocketAutoResponse(new Pair("ping", "pong"));
  }

  private db(): Database {
    return createDatabase(this.env.DB as D1Client);
  }

  private socket(ws: HibernatableWebSocket): RoomSocket {
    const existing = this.wrapped.get(ws);
    if (existing !== undefined) return existing;
    const socket: RoomSocket = {
      send: (data) => ws.send(data),
      close: (code, reason) => {
        try {
          ws.serializeAttachment(null);
          ws.close(code, reason);
        } catch {
          // Already closed.
        }
      },
      getState: () => (ws.deserializeAttachment() as ConnectionState | null) ?? null,
      setState: (state) => ws.serializeAttachment(state),
    };
    this.wrapped.set(ws, socket);
    return socket;
  }

  private room(): RoomCore {
    if (this.core !== null) return this.core;
    const db = () => this.db();
    this.core = new RoomCore(
      new RoomStore(this.ctx.storage.sql),
      {
        check: async (ticket) => checkBookRoomAccess(db(), ticket, this.bookIdOrThrow()),
        writeBack: async (ticket, pageId, text) => {
          await writeBackPageText(db(), ticket, this.bookIdOrThrow(), pageId, text);
        },
      },
      {
        sockets: () => this.ctx.getWebSockets().map((ws) => this.socket(ws)),
        now: () => Date.now(),
        later: (fn, ms) => {
          setTimeout(() => {
            this.ctx.waitUntil(fn().catch((error: unknown) => logger.log("error", "room.flush_failed", { error: error instanceof Error ? error.name : "unknown" })));
          }, ms);
        },
        getAlarm: () => this.ctx.storage.getAlarm(),
        setAlarm: (at) => this.ctx.storage.setAlarm(at),
        deleteAlarm: () => this.ctx.storage.deleteAlarm(),
        wipeStorage: async () => {
          await this.ctx.storage.deleteAlarm();
          await this.ctx.storage.deleteAll();
          this.core = null;
        },
      },
      {
        isSessionEnded: (error) => error instanceof BookRoomSessionEndedError,
        denyReason: (error) => (error instanceof AccessDeniedError ? error.reason : null),
      },
      logger,
    );
    return this.core;
  }

  private bookIdOrThrow(): string {
    const [row] = this.ctx.storage.sql.exec(`SELECT value FROM meta WHERE key = 'book_id'`).toArray();
    if (typeof row?.value !== "string") throw new Error("Room has no book");
    return row.value;
  }

  /** The WebSocket upgrade, forwarded by the web app's Worker after it authorized `bookRoom.join`. */
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
    const ticket = parseTicket(request.headers.get(roomHeaders.ticket));
    const bookId = idSchema.safeParse(request.headers.get(roomHeaders.book));
    if (ticket === null || !bookId.success) return new Response(null, { status: 400 });

    let access;
    // No room in memory means no write-back in flight (and no storage created for a refused socket).
    const readAtEpoch = this.core?.currentWriteEpoch() ?? 0;
    try {
      access = await checkBookRoomAccess(this.db(), ticket, bookId.data);
    } catch (error) {
      const status = error instanceof BookRoomSessionEndedError ? 401 : error instanceof AccessDeniedError ? 404 : 503;
      if (status === 503) logger.log("error", "room.connect_check_failed", { error: error instanceof Error ? error.name : "unknown" });
      return new Response(null, { status });
    }

    const Pair = (globalThis as unknown as { WebSocketPair: new () => Record<0 | 1, HibernatableWebSocket> }).WebSocketPair;
    const pair = new Pair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    await this.room().connect(this.socket(server), bookId.data, ticket, access, readAtEpoch);
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }

  async webSocketMessage(ws: HibernatableWebSocket, message: string | ArrayBuffer): Promise<void> {
    try {
      await this.room().message(this.socket(ws), message);
    } catch (error) {
      logger.log("error", "room.message_failed", { error: error instanceof Error ? error.name : "unknown" });
      this.socket(ws).close(1011, "error");
    }
  }

  async webSocketClose(ws: HibernatableWebSocket): Promise<void> {
    await this.closed(ws);
  }

  async webSocketError(ws: HibernatableWebSocket): Promise<void> {
    await this.closed(ws);
  }

  private async closed(ws: HibernatableWebSocket): Promise<void> {
    const socket = this.socket(ws);
    socket.close(1000, "closed");
    if (this.wiped) return;
    try {
      await this.room().closed(socket);
    } catch (error) {
      logger.log("error", "room.close_failed", { error: error instanceof Error ? error.name : "unknown" });
    }
  }

  async alarm(): Promise<void> {
    await this.room().alarm();
  }

  /** RPC from the retention job (SS-121): the book was deleted. Wipes the document, every snapshot and the sockets. */
  async wipe(): Promise<void> {
    this.wiped = true;
    await this.room().wipe();
  }

  /** Whether this room ever stored anything (reading doesn't create storage). */
  private hasStorage(): boolean {
    return this.ctx.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'`).toArray().length > 0;
  }

  /** RPC from the retention job (SS-121): these pages were deleted. Removes them from the document and the version history. */
  async removePages(pageIds: unknown): Promise<void> {
    const ids = removePagesInput.parse(pageIds);
    // Most books never had a room: don't create one just to remove nothing.
    if (!this.hasStorage()) return;
    await this.room().removePages(ids);
  }
}
