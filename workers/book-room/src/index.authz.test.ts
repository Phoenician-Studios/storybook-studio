import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sqlite } from "../test/helpers";
import type { DurableObjectStateLike, Env, HibernatableWebSocket } from "./runtime";

// The Worker entry (src/index.ts) and the Durable Object's boundary (SS-121):
// the room accepts a WebSocket only after it re-checks the ticket through the
// data-access layer (mocked here; its D1 tests are in
// packages/db/test/access/bookRoom.authz.test.ts), validates the internal
// headers and RPC input with zod, and the Worker itself answers nothing.
// Allowed, denied and cross-family cases. Synthetic IDs only.

class AccessDeniedError extends Error {
  override name = "AccessDeniedError";
  constructor(readonly reason: string) {
    super("Access denied");
  }
}
class BookRoomSessionEndedError extends Error {
  override name = "BookRoomSessionEndedError";
}

const checkBookRoomAccess = vi.fn();
vi.mock("@storybook-studio/db/access", () => ({ AccessDeniedError, createDatabase: (d1: unknown) => d1 }));
vi.mock("@storybook-studio/db/access/book-room", () => ({
  BookRoomSessionEndedError,
  checkBookRoomAccess: (...args: unknown[]) => checkBookRoomAccess(...args),
  writeBackPageText: vi.fn(),
}));

const { default: worker, BookRoom } = await import("./index");
const { roomHeaders } = await import("./room");

class FakeWs implements HibernatableWebSocket {
  sent: unknown[] = [];
  attachment: unknown = null;
  closed: number | null = null;
  send(data: unknown) {
    this.sent.push(data);
  }
  close(code?: number) {
    this.closed = code ?? 1000;
  }
  serializeAttachment(value: unknown) {
    this.attachment = value;
  }
  deserializeAttachment() {
    return this.attachment;
  }
}

function fakeState() {
  const accepted: FakeWs[] = [];
  const state: DurableObjectStateLike & { accepted: FakeWs[]; alarm: number | null; deletedAll: number } = {
    accepted,
    alarm: null,
    deletedAll: 0,
    acceptWebSocket: (ws) => accepted.push(ws as FakeWs),
    getWebSockets: () => accepted,
    setWebSocketAutoResponse: () => undefined,
    waitUntil: () => undefined,
    storage: {
      sql: sqlite(),
      getAlarm: async () => state.alarm,
      setAlarm: async (at) => {
        state.alarm = at;
      },
      deleteAlarm: async () => {
        state.alarm = null;
      },
      deleteAll: async () => {
        state.deletedAll++;
      },
    },
  };
  return state;
}

const env: Env = { DB: { prepare: () => null } };
const parentTicket = { sessionId: "session-a", actor: { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } };

function upgrade(headers: Record<string, string>): Request {
  return new Request("https://book-room.internal/", { headers: { upgrade: "websocket", ...headers } });
}

beforeEach(() => {
  checkBookRoomAccess.mockReset();
  // Node's Response refuses status 101 and has no WebSocketPair; workerd has both.
  vi.stubGlobal(
    "WebSocketPair",
    class {
      0 = new FakeWs();
      1 = new FakeWs();
    },
  );
  vi.stubGlobal(
    "Response",
    class {
      constructor(
        readonly body: unknown,
        readonly init: { status: number; webSocket?: unknown } = { status: 200 },
      ) {}
      get status() {
        return this.init.status;
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the Worker entry", () => {
  it("answers 404 to any request: it has no route, only the Durable Object binding reaches the room", async () => {
    const response = await worker.fetch();
    expect(response.status).toBe(404);
  });
});

describe("BookRoom.fetch (the WebSocket upgrade)", () => {
  it("allowed: accepts the socket after re-checking the ticket, and starts the minute re-check", async () => {
    checkBookRoomAccess.mockResolvedValue({ canEdit: true, pages: [{ id: "page-1", text: "Synthetic", editable: true }] });
    const state = fakeState();
    const room = new BookRoom(state, env);
    const response = await room.fetch(upgrade({ [roomHeaders.ticket]: JSON.stringify(parentTicket), [roomHeaders.book]: "book-a" }));
    expect(response.status).toBe(101);
    expect(checkBookRoomAccess).toHaveBeenCalledWith(env.DB, parentTicket, "book-a");
    expect(state.accepted).toHaveLength(1);
    expect(state.alarm).not.toBeNull();
    expect(JSON.parse(String(state.accepted[0]?.sent[0]))).toMatchObject({ type: "access", canEdit: true, editablePageIds: ["page-1"] });
  });

  it("denied: a revoked or missing book, an ended session, or a failed check never gets a socket", async () => {
    const state = fakeState();
    const room = new BookRoom(state, env);
    const request = () => upgrade({ [roomHeaders.ticket]: JSON.stringify(parentTicket), [roomHeaders.book]: "book-a" });
    checkBookRoomAccess.mockRejectedValueOnce(new AccessDeniedError("consent_required"));
    expect((await room.fetch(request())).status).toBe(404);
    checkBookRoomAccess.mockRejectedValueOnce(new BookRoomSessionEndedError());
    expect((await room.fetch(request())).status).toBe(401);
    checkBookRoomAccess.mockRejectedValueOnce(new TypeError("d1 down"));
    expect((await room.fetch(request())).status).toBe(503);
    expect(state.accepted).toEqual([]);
  });

  it("denied: no upgrade, or a ticket or book ID that fails validation (zod)", async () => {
    const room = new BookRoom(fakeState(), env);
    expect((await room.fetch(new Request("https://book-room.internal/"))).status).toBe(426);
    expect((await room.fetch(upgrade({ [roomHeaders.book]: "book-a" }))).status).toBe(400);
    expect((await room.fetch(upgrade({ [roomHeaders.ticket]: "{not json", [roomHeaders.book]: "book-a" }))).status).toBe(400);
    const extra = { ...parentTicket, actor: { ...parentTicket.actor, isAdmin: true } };
    expect((await room.fetch(upgrade({ [roomHeaders.ticket]: JSON.stringify(extra), [roomHeaders.book]: "book-a" }))).status).toBe(400);
    expect((await room.fetch(upgrade({ [roomHeaders.ticket]: JSON.stringify(parentTicket), [roomHeaders.book]: "" }))).status).toBe(400);
    expect(checkBookRoomAccess).not.toHaveBeenCalled();
  });

  it("cross-family: another family's ticket is refused by the policy and gets no socket", async () => {
    checkBookRoomAccess.mockRejectedValue(new AccessDeniedError("outside_family"));
    const state = fakeState();
    const room = new BookRoom(state, env);
    const other = { sessionId: "session-c", actor: { kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: true } };
    expect((await room.fetch(upgrade({ [roomHeaders.ticket]: JSON.stringify(other), [roomHeaders.book]: "book-a" }))).status).toBe(404);
    expect(state.accepted).toEqual([]);
  });
});

describe("BookRoom RPC from the retention job", () => {
  it("removePages on a book whose room was never opened creates no storage", async () => {
    const state = fakeState();
    const room = new BookRoom(state, env);
    await room.removePages(["page-1"]);
    expect(state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table'`).toArray()).toEqual([]);
  });

  it("sockets closing after a wipe don't create storage again", async () => {
    checkBookRoomAccess.mockResolvedValue({ canEdit: true, pages: [{ id: "page-1", text: "", editable: true }] });
    const state = fakeState();
    // deleteAll drops the tables, as the runtime's does.
    state.storage.deleteAll = async () => {
      state.deletedAll++;
      for (const { name } of state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).toArray()) {
        state.storage.sql.exec(`DROP TABLE ${String(name)}`);
      }
    };
    const room = new BookRoom(state, env);
    await room.fetch(upgrade({ [roomHeaders.ticket]: JSON.stringify(parentTicket), [roomHeaders.book]: "book-a" }));
    await room.wipe();
    await room.webSocketClose(state.accepted[0] as FakeWs);
    expect(state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).toArray()).toEqual([]);
  });

  it("wipe deletes the storage and closes sockets; removePages validates its input", async () => {
    checkBookRoomAccess.mockResolvedValue({ canEdit: true, pages: [{ id: "page-1", text: "", editable: true }] });
    const state = fakeState();
    const room = new BookRoom(state, env);
    await room.fetch(upgrade({ [roomHeaders.ticket]: JSON.stringify(parentTicket), [roomHeaders.book]: "book-a" }));
    await expect(room.removePages(["not a page id"])).rejects.toThrow();
    await expect(room.removePages([])).rejects.toThrow();
    await room.removePages(["page-1"]);
    await room.wipe();
    expect(state.deletedAll).toBe(1);
    expect(state.accepted[0]?.closed).toBe(4410);
  });
});
