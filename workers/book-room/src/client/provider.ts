import * as Y from "yjs";
import { closeCodes, decodeSync, encodeSync, noticeCodes, serverMessage, type PersonKey } from "../core/protocol";

// The browser side of a book's live editing room (SS-121): keeps a Y.Doc in
// step with the room over one WebSocket, reconnecting with backoff, and
// reports who may edit which page and who is in the book. The editor adopts
// it later (TipTap Collaboration on `page:<page id>`, see
// docs/live-editing.md); nothing here renders anything.
//
// Edits made while disconnected stay in the doc and reach the room on the
// next connection (the room's step 1, then this client's step 2), so live
// and take-turns editing merge without loss.

/** The WebSocket members the client uses (the browser's WebSocket; a fake in tests). */
export interface RoomWebSocket {
  binaryType: string;
  readonly readyState: number;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: ((event: { readonly code: number }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export type BookRoomStatus =
  /** Opening, or waiting to reconnect. */
  | "connecting"
  /** In the room and in sync. */
  | "connected"
  /** The book is gone, or the client was closed: no more reconnecting. */
  | "ended"
  /**
   * The room refused one of this client's changes (see `notice`), so this
   * document holds history the room will never have. The client has stopped;
   * start again with a fresh `Y.Doc` and a new client (`useBookRoom` does).
   */
  | "out_of_step"
  /**
   * The room couldn't be opened after several tries in a row (signed out,
   * access ended, offline). The client has stopped trying; `retry()` starts
   * again (for example when the person comes back to the tab).
   */
  | "unavailable";

export interface BookRoomState {
  readonly status: BookRoomStatus;
  readonly synced: boolean;
  readonly you: PersonKey | null;
  readonly canEdit: boolean;
  readonly editablePageIds: readonly string[];
  /** Who is in the book now and which page they have open (IDs the family already sees; no names, no chat). */
  readonly people: readonly { readonly person: PersonKey; readonly pageId: string | null }[];
  /** The last notice from the room: read-only, the book is too large, refused, rate-limited. */
  readonly notice: (typeof noticeCodes)[number] | null;
}

export interface BookRoomClientOptions {
  readonly url: string;
  /** The book's document. Must be created with `new Y.Doc({ gc: false })`. */
  readonly doc: Y.Doc;
  readonly createSocket?: (url: string) => RoomWebSocket;
  readonly onChange?: (state: BookRoomState) => void;
  /** Milliseconds between keepalive pings (answered by the runtime, so the room stays asleep). */
  readonly pingMs?: number;
  /** Failed opens in a row before the client stops trying (status "unavailable"). */
  readonly maxAttempts?: number;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

const open = 1;
// 0.5 + 1 + 2 + 4 + 8 + 16 + 30 + 30 s: about a minute and a half of trying.
const defaultMaxAttempts = 8;
const initial: BookRoomState = { status: "connecting", synced: false, you: null, canEdit: false, editablePageIds: [], people: [], notice: null };

export class BookRoomClient {
  private socket: RoomWebSocket | null = null;
  private attempt = 0;
  private stopped = false;
  private pingTimer: unknown = null;
  private retryTimer: unknown = null;
  private current: BookRoomState = initial;
  private pageId: string | null = null;

  private readonly onUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this || this.socket?.readyState !== open || !this.current.canEdit) return;
    this.socket.send(encodeSync({ kind: "update", update }));
  };

  constructor(private readonly options: BookRoomClientOptions) {
    // The room accepts only history it can place on a page. A doc that
    // garbage-collects turns deleted offline content into GC ranges, which
    // the room refuses, so a reconnect would be refused whole.
    if (options.doc.gc) throw new Error("BookRoomClient needs a Y.Doc created with { gc: false }");
    options.doc.on("update", this.onUpdate);
  }

  get state(): BookRoomState {
    return this.current;
  }

  private set(next: Partial<BookRoomState>): void {
    this.current = { ...this.current, ...next };
    this.options.onChange?.(this.current);
  }

  private timer(fn: () => void, ms: number): unknown {
    return (this.options.setTimer ?? ((f, t) => setTimeout(f, t)))(fn, ms);
  }

  private clear(handle: unknown): void {
    if (handle !== null) (this.options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(handle);
  }

  connect(): void {
    if (this.stopped || this.socket !== null) return;
    const socket = (this.options.createSocket ?? ((url) => new WebSocket(url) as unknown as RoomWebSocket))(this.options.url);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    this.set({ status: "connecting", synced: false });
    socket.onopen = () => {
      this.attempt = 0;
      socket.send(encodeSync({ kind: "step1", stateVector: Y.encodeStateVector(this.options.doc) }));
      if (this.pageId !== null) socket.send(JSON.stringify({ type: "presence", pageId: this.pageId }));
      this.schedulePing();
    };
    socket.onmessage = (event) => this.receive(socket, event.data);
    socket.onerror = () => undefined;
    socket.onclose = (event) => this.closed(socket, event.code);
  }

  private schedulePing(): void {
    this.clear(this.pingTimer);
    this.pingTimer = this.timer(() => {
      if (this.socket?.readyState === open) this.socket.send("ping");
      if (!this.stopped) this.schedulePing();
    }, this.options.pingMs ?? 30_000);
  }

  private receive(socket: RoomWebSocket, data: unknown): void {
    if (typeof data === "string") {
      if (data === "pong") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      const result = serverMessage.safeParse(parsed);
      if (!result.success) return;
      const message = result.data;
      if (message.type === "access") this.set({ you: message.you, canEdit: message.canEdit, editablePageIds: message.editablePageIds });
      else if (message.type === "presence") this.set({ people: message.people });
      else this.set({ notice: message.code });
      return;
    }
    const bytes = data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null;
    if (bytes === null) return;
    const message = decodeSync(bytes);
    if (message === null) return;
    if (message.kind === "step1") {
      socket.send(encodeSync({ kind: "step2", update: Y.encodeStateAsUpdate(this.options.doc, message.stateVector) }));
      return;
    }
    Y.applyUpdate(this.options.doc, message.update, this);
    if (message.kind === "step2") this.set({ status: "connected", synced: true });
  }

  private closed(socket: RoomWebSocket, code: number): void {
    if (this.socket !== socket) return;
    this.socket = null;
    this.clear(this.pingTimer);
    this.pingTimer = null;
    if (this.stopped || code === closeCodes.gone) {
      this.set({ status: "ended", synced: false, people: [] });
      return;
    }
    if (code === closeCodes.outOfStep) {
      // Nothing this doc sends can be placed any more: stop for good.
      this.stopped = true;
      this.options.doc.off("update", this.onUpdate);
      this.set({ status: "out_of_step", synced: false, people: [] });
      return;
    }
    // A refused upgrade (signed out, access ended, book deleted) reaches the
    // browser as a plain failed open, so give up after a few in a row rather
    // than asking the server (and its audit log) every 30 s for as long as
    // the tab stays open.
    if (this.attempt >= (this.options.maxAttempts ?? defaultMaxAttempts)) {
      this.set({ status: "unavailable", synced: false, people: [] });
      return;
    }
    this.set({ status: "connecting", synced: false, people: [] });
    // 0.5 s, 1 s, 2 s ... up to 30 s.
    const delay = Math.min(30_000, 500 * 2 ** this.attempt++);
    this.retryTimer = this.timer(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  /** Try again after the client gave up ("unavailable"). */
  retry(): void {
    if (this.stopped || this.current.status !== "unavailable") return;
    this.attempt = 0;
    this.connect();
  }

  /** Tell the room which page this person has open (or none). */
  setPage(pageId: string | null): void {
    this.pageId = pageId;
    if (this.socket?.readyState === open) this.socket.send(JSON.stringify({ type: "presence", pageId }));
  }

  /** Leave the room for good. The doc keeps its content. */
  destroy(): void {
    this.stopped = true;
    this.clear(this.pingTimer);
    this.clear(this.retryTimer);
    this.options.doc.off("update", this.onUpdate);
    const socket = this.socket;
    this.socket = null;
    socket?.close(1000, "bye");
    this.set({ status: "ended", synced: false, people: [] });
  }
}
