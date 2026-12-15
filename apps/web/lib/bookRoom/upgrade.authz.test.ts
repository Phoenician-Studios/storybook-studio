import { beforeEach, describe, expect, it, vi } from "vitest";

// The book room's WebSocket upgrade (SS-121), answered by the web app's
// Worker entry before OpenNext. The session and `bookRoom.join` are decided by
// openBookRoom (its D1 tests: packages/db/test/access/bookRoom.authz.test.ts);
// here: the boundary forwards only what it authorized, never the cookie, and
// answers a bare 404 on any denial. Allowed, denied and cross-family cases.
// Synthetic IDs only.

class AccessDeniedError extends Error {
  override name = "AccessDeniedError";
  constructor(readonly reason: string) {
    super("Access denied");
  }
}
class AuthNotConfiguredError extends Error {
  override name = "AuthNotConfiguredError";
}
class InvalidInputError extends Error {
  override name = "InvalidInputError";
}

const openBookRoom = vi.fn();
const parseParentAuthConfig = vi.fn(() => ({}));
vi.mock("@storybook-studio/db/access", () => ({
  AccessDeniedError,
  AuthNotConfiguredError,
  InvalidInputError,
  createDatabase: (d1: unknown) => d1,
  createParentAuth: () => ({ synthetic: "auth" }),
  parseParentAuthConfig: (...args: unknown[]) => parseParentAuthConfig(...(args as [])),
}));
vi.mock("@storybook-studio/db/access/book-room", () => ({ openBookRoom: (...args: unknown[]) => openBookRoom(...args) }));
vi.mock("../log", () => ({ serverLog: { log: vi.fn() }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));

const { handleBookRoomUpgrade, roomHeaders } = await import("./upgrade");

const origin = "https://app.example.test";
const bookId = "11111111-2222-4333-8444-555555555555";
const parentTicket = { sessionId: "session-a", actor: { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } };

function upgrade(path = `/api/books/${bookId}/room`, headers: Record<string, string> = {}): Request {
  return new Request(`${origin}${path}`, {
    headers: { upgrade: "websocket", origin, cookie: "session=synthetic-cookie", "sec-websocket-key": "c3ludGhldGljLWtleQ==", "sec-websocket-version": "13", ...headers },
  });
}

function env() {
  const forwarded: Request[] = [];
  const names: string[] = [];
  return {
    forwarded,
    names,
    env: {
      APP_ENV: "staging",
      APP_URL: origin,
      DB: { prepare: () => null },
      BOOK_ROOM: {
        idFromName: (name: string) => {
          names.push(name);
          return `id:${name}`;
        },
        get: () => ({
          fetch: async (request: Request) => {
            forwarded.push(request);
            return new Response("room", { status: 200 });
          },
        }),
      },
    },
  };
}

beforeEach(() => {
  openBookRoom.mockReset();
});

describe("handleBookRoomUpgrade", () => {
  it("leaves every other request to the Next.js app", async () => {
    expect(await handleBookRoomUpgrade(new Request(`${origin}/family`), env().env)).toBeNull();
    expect(await handleBookRoomUpgrade(new Request(`${origin}/api/books/${bookId}/room/extra`), env().env)).toBeNull();
  });

  it("allowed: forwards the upgrade to the book's own room with the ticket, never the cookie", async () => {
    openBookRoom.mockResolvedValue({ ticket: parentTicket, access: { canEdit: true, pages: [] } });
    const e = env();
    const response = await handleBookRoomUpgrade(upgrade(), e.env);
    expect(response?.status).toBe(200);
    expect(openBookRoom).toHaveBeenCalledWith({ synthetic: "auth" }, e.env.DB, expect.any(Headers), bookId);
    expect(e.names).toEqual([bookId]);
    const forwarded = e.forwarded[0];
    expect(forwarded?.headers.get(roomHeaders.ticket)).toBe(JSON.stringify(parentTicket));
    expect(forwarded?.headers.get(roomHeaders.book)).toBe(bookId);
    expect(forwarded?.headers.get("upgrade")).toBe("websocket");
    expect(forwarded?.headers.get("sec-websocket-key")).toBe("c3ludGhldGljLWtleQ==");
    expect(forwarded?.headers.get("cookie")).toBeNull();
  });

  it("denied: no session, no consent, a legal hold or a missing book all answer a bare 404 and reach no room", async () => {
    for (const reason of ["not_found", "consent_required", "legal_hold"]) {
      openBookRoom.mockRejectedValueOnce(new AccessDeniedError(reason));
      const e = env();
      const response = await handleBookRoomUpgrade(upgrade(), e.env);
      expect(response?.status).toBe(404);
      expect(e.forwarded).toEqual([]);
    }
    openBookRoom.mockRejectedValueOnce(new InvalidInputError("bookId"));
    expect((await handleBookRoomUpgrade(upgrade(), env().env))?.status).toBe(404);
  });

  it("denied: not a WebSocket upgrade, a cross-site origin, or no origin at all", async () => {
    const e = env();
    expect((await handleBookRoomUpgrade(new Request(`${origin}/api/books/${bookId}/room`), e.env))?.status).toBe(426);
    expect((await handleBookRoomUpgrade(upgrade(undefined, { origin: "https://evil.example.test" }), e.env))?.status).toBe(403);
    const noOrigin = upgrade();
    const headers = new Headers(noOrigin.headers);
    headers.delete("origin");
    expect((await handleBookRoomUpgrade(new Request(noOrigin.url, { headers }), e.env))?.status).toBe(403);
    expect(openBookRoom).not.toHaveBeenCalled();
  });

  it("fails closed: no bindings, or auth not configured", async () => {
    expect((await handleBookRoomUpgrade(upgrade(), { APP_URL: origin }))?.status).toBe(503);
    openBookRoom.mockRejectedValueOnce(new AuthNotConfiguredError("missing"));
    expect((await handleBookRoomUpgrade(upgrade(), env().env))?.status).toBe(503);
    openBookRoom.mockRejectedValueOnce(new TypeError("synthetic"));
    expect((await handleBookRoomUpgrade(upgrade(), env().env))?.status).toBe(503);
  });

  it("cross-family: another family's parent is refused by the policy and never reaches the room", async () => {
    openBookRoom.mockRejectedValue(new AccessDeniedError("outside_family"));
    const e = env();
    expect((await handleBookRoomUpgrade(upgrade(), e.env))?.status).toBe(404);
    expect(e.forwarded).toEqual([]);
    expect(e.names).toEqual([]);
  });
});
