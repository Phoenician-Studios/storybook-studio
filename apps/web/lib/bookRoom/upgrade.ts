import { bookIdFromRoomPath } from "@storybook-studio/book-room/client";
import {
  AccessDeniedError,
  AuthNotConfiguredError,
  createDatabase,
  createParentAuth,
  InvalidInputError,
  parseParentAuthConfig,
  type D1Client,
} from "@storybook-studio/db/access";
import { openBookRoom } from "@storybook-studio/db/access/book-room";
import { emailSenderFor } from "../email";
import { errorName, serverLog } from "../log";

// The WebSocket upgrade for a book's live editing room (SS-121), handled by
// the web app's Worker entry (worker.ts) before OpenNext: a Next.js route
// handler can't answer a WebSocket upgrade. It runs on the web app's own host,
// so the parent's session cookie comes with it.
//
// It resolves the session (the parent, or the child signed in under it in kid
// mode) and authorizes `bookRoom.join` through @storybook-studio/db/access,
// then forwards the upgrade to the book's Durable Object with a ticket (the
// session's ID and the actor) in internal headers. The cookie is not
// forwarded. The room checks the ticket again before it accepts the socket,
// and every minute while it stays open. Denials answer a bare 404, like
// every other route: never why.

/** Internal headers the room reads (workers/book-room src/room.ts `roomHeaders`). */
export const roomHeaders = { ticket: "x-book-room-ticket", book: "x-book-room-book" } as const;

/** The BOOK_ROOM binding (workers/book-room's Durable Object namespace), as the upgrade uses it. */
export interface BookRoomNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNamespace(value: unknown): value is BookRoomNamespace {
  return isObject(value) && typeof value.idFromName === "function" && typeof value.get === "function";
}

function status(code: number): Response {
  return new Response(null, { status: code });
}

/** The request's own origin and the app's configured one: a cross-site page can't open a room with the parent's cookie. */
function sameOrigin(request: Request, appUrl: unknown): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return false;
  const allowed = new Set([new URL(request.url).origin]);
  if (typeof appUrl === "string" && URL.canParse(appUrl)) allowed.add(new URL(appUrl).origin);
  return allowed.has(origin);
}

/**
 * Answer a room upgrade, or null when the request isn't for a room (the
 * Worker entry then hands it to OpenNext). `env` is the Worker's env.
 */
export async function handleBookRoomUpgrade(request: Request, env: unknown): Promise<Response | null> {
  const bookId = bookIdFromRoomPath(new URL(request.url).pathname);
  if (bookId === null) return null;
  if (request.method !== "GET" || request.headers.get("upgrade")?.toLowerCase() !== "websocket") return status(426);
  if (!isObject(env) || !isObject(env.DB) || !isNamespace(env.BOOK_ROOM)) {
    serverLog.log("error", "book_room.not_configured", { alert: true });
    return status(503);
  }
  if (!sameOrigin(request, env.APP_URL)) return status(403);

  const db = createDatabase(env.DB as D1Client);
  let ticket;
  try {
    const config = parseParentAuthConfig(
      { APP_ENV: env.APP_ENV, APP_URL: env.APP_URL, BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET, TURNSTILE_SECRET_KEY: env.TURNSTILE_SECRET_KEY },
      emailSenderFor({ APP_ENV: env.APP_ENV, PLUNK_SECRET_KEY: env.PLUNK_SECRET_KEY, EMAIL_FROM: env.EMAIL_FROM }),
      (level, message) => serverLog.log(level, "auth.better_auth", { message }),
    );
    ({ ticket } = await openBookRoom(createParentAuth(db, config), db, request.headers, bookId));
  } catch (error) {
    if (error instanceof AccessDeniedError || error instanceof InvalidInputError) return status(404);
    if (error instanceof AuthNotConfiguredError) return status(503);
    serverLog.log("error", "book_room.open_failed", { error: errorName(error) });
    return status(503);
  }

  const headers = new Headers();
  headers.set("upgrade", "websocket");
  for (const name of ["sec-websocket-key", "sec-websocket-version", "sec-websocket-extensions", "sec-websocket-protocol"]) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set(roomHeaders.ticket, JSON.stringify(ticket));
  headers.set(roomHeaders.book, bookId);
  const room = env.BOOK_ROOM.get(env.BOOK_ROOM.idFromName(bookId));
  return room.fetch(new Request("https://book-room.internal/", { method: "GET", headers }));
}
