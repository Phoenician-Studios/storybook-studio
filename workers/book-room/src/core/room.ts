import * as Y from "yjs";
import type { BookRoomAccess, BookRoomPage, BookRoomTicket } from "@storybook-studio/db/access/book-room";
import { changedPages, clearPage, documentPageIds, isEmptyUpdate, overfillsPage, pageText, setPageText, touchedPages, writtenClients } from "./document";
import {
  chunkBytes,
  compactAfterUpdates,
  flushDelayMs,
  maxDocumentBytes,
  maxBytesPerWindow,
  maxControlBytes,
  maxSyncBytes,
  maxMessagesPerWindow,
  maxPageTextLength,
  maxPages,
  messageWindowMs,
  recheckIntervalMs,
  snapshotIntervalMs,
} from "./limits";
import { clientMessage, closeCodes, decodeSync, encodeSync, type PersonKey, type ServerMessage } from "./protocol";
import type { RoomStore } from "./store";

// One book's live editing room (SS-121), independent of the Workers runtime
// so it can be tested in Node. The Durable Object (../room.ts) gives it the
// sockets, its SQLite storage, the alarm and the data-access calls.
//
// Sockets use the WebSocket Hibernation API: between messages the Durable
// Object may be evicted from memory with the sockets kept open. Everything a
// socket needs survives in its attachment (`ConnectionState`), and the
// document is loaded again from storage on the next message. Changes are held
// in memory for `flushDelayMs` at most, so a hibernation never loses one.

/** What the room keeps with each socket (serialized with it across hibernation). IDs and flags only. */
export interface ConnectionState {
  readonly ticket: BookRoomTicket;
  readonly canEdit: boolean;
  /** Pages this person may change. */
  readonly editable: readonly string[];
  /** The page this person says they have open, for presence. */
  readonly pageId: string | null;
  readonly windowStart: number;
  readonly count: number;
  /** Bytes received in the current window. */
  readonly bytes: number;
}

export interface RoomSocket {
  send(data: string | Uint8Array): void;
  close(code: number, reason: string): void;
  getState(): ConnectionState | null;
  setState(state: ConnectionState): void;
}

/** The data-access calls the room makes (`@storybook-studio/db/access/book-room`), bound to D1. */
export interface RoomAccess {
  /** Throws `BookRoomSessionEndedError` or `AccessDeniedError` when the socket must close. */
  check(ticket: BookRoomTicket): Promise<BookRoomAccess>;
  writeBack(ticket: BookRoomTicket, pageId: string, text: string): Promise<void>;
}

export interface RoomHost {
  /** Every open socket of the room. */
  sockets(): RoomSocket[];
  now(): number;
  /** Run `fn` after `ms` (keeps the object in memory until then). */
  later(fn: () => Promise<void>, ms: number): void;
  /** When the alarm is set for, or null. */
  getAlarm(): Promise<number | null>;
  setAlarm(at: number): Promise<void>;
  deleteAlarm(): Promise<void>;
  /** Delete everything the room stores. */
  wipeStorage(): Promise<void>;
}

export interface RoomLogger {
  log(level: "info" | "warn" | "error", event: string, fields?: Readonly<Record<string, string | number | boolean | null>>): void;
}

/** How the room tells a session that ended, a denial and a deleted book apart (the data-access errors). */
export interface AccessErrorKinds {
  isSessionEnded(error: unknown): boolean;
  /** The policy's deny reason, or null if the error isn't a denial. */
  denyReason(error: unknown): string | null;
}

const meta = {
  bookId: "book_id",
  pageIds: "page_ids",
  lastSnapshotAt: "last_snapshot_at",
  dirty: "dirty",
  tooLarge: "too_large",
  writeBackRetries: "write_back_retries",
} as const;

/** With nobody connected, a failed write-back is retried this many times (every snapshot interval), then waits for the next connection. */
export const maxWriteBackRetries = 6;

function personOf(ticket: BookRoomTicket): PersonKey {
  return ticket.actor.kind === "parent" ? { kind: "parent", id: ticket.actor.parentUserId } : { kind: "child", id: ticket.actor.childProfileId };
}

function byteLength(data: string | ArrayBuffer | Uint8Array): number {
  return typeof data === "string" ? new TextEncoder().encode(data).length : data.byteLength;
}

export class RoomCore {
  private doc: Y.Doc | null = null;
  private pending: Uint8Array[] = [];
  private flushQueued = false;
  /** Pages changed since the last flush, and who changed them last. */
  private editors = new Map<string, BookRoomTicket>();

  constructor(
    private readonly store: RoomStore,
    private readonly access: RoomAccess,
    private readonly host: RoomHost,
    private readonly errors: AccessErrorKinds,
    private readonly log: RoomLogger,
  ) {}

  /** The document, loaded from storage the first time it is needed after a wake-up. */
  private ensureDoc(): Y.Doc {
    if (this.doc !== null) return this.doc;
    const doc = new Y.Doc({ gc: true });
    for (const update of this.store.loadDocument()) Y.applyUpdate(doc, update, "storage");
    // The room's own writes (seeding from D1, removing deleted pages) use this client.
    this.store.setClientOwner(doc.clientID, "room");
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      this.pending.push(update);
      this.broadcast(encodeSync({ kind: "update", update }), origin);
      this.queueFlush();
    });
    doc.on("afterTransaction", (transaction: Y.Transaction) => {
      const sender = transaction.origin as RoomSocket | null;
      const state = sender !== null && typeof sender === "object" && "getState" in sender ? sender.getState() : null;
      if (state === null) return;
      for (const pageId of changedPages(doc, transaction)) this.editors.set(pageId, state.ticket);
    });
    this.doc = doc;
    return doc;
  }

  private queueFlush(): void {
    if (this.flushQueued) return;
    this.flushQueued = true;
    this.host.later(async () => {
      this.flushQueued = false;
      await this.flush();
    }, flushDelayMs);
  }

  private broadcast(data: string | Uint8Array, except: unknown = null): void {
    for (const socket of this.host.sockets()) {
      if (socket === except || socket.getState() === null) continue;
      try {
        socket.send(data);
      } catch {
        // A socket closing under us; its close event cleans up.
      }
    }
  }

  private send(socket: RoomSocket, message: ServerMessage): void {
    socket.send(JSON.stringify(message));
  }

  private accessMessage(state: ConnectionState): ServerMessage {
    return { type: "access", you: personOf(state.ticket), canEdit: state.canEdit, editablePageIds: [...state.editable] };
  }

  private presence(except: RoomSocket | null = null): void {
    const seen = new Map<string, { person: PersonKey; pageId: string | null }>();
    for (const socket of this.host.sockets()) {
      if (socket === except) continue;
      const state = socket.getState();
      if (state === null) continue;
      const person = personOf(state.ticket);
      seen.set(`${person.kind}:${person.id}`, { person, pageId: state.pageId });
    }
    const message: ServerMessage = { type: "presence", people: [...seen.values()] };
    const data = JSON.stringify(message);
    for (const socket of this.host.sockets()) {
      if (socket !== except && socket.getState() !== null) socket.send(data);
    }
  }

  private tooLarge(): boolean {
    return this.store.getMeta(meta.tooLarge) === "1";
  }

  /**
   * Bring the document in line with the book's pages in D1: seed a page the
   * room hasn't seen, take D1's words when they changed outside the room, and
   * empty a page D1 no longer has. D1 is the source of truth.
   */
  /**
   * Bumped when a write-back to D1 starts and when it ends. A page read taken
   * while it was unchanged can't predate a write-back the room already
   * recorded; any other read may, and must not undo the room's own save.
   */
  private writeEpoch = 0;

  /** Pass to `reconcile` the epoch read before the D1 check that produced its pages. */
  currentWriteEpoch(): number {
    return this.writeEpoch;
  }

  private reconcile(pages: readonly BookRoomPage[], readAtEpoch: number): void {
    const doc = this.ensureDoc();
    const known = new Map(this.store.pageSync().map((row) => [row.pageId, row]));
    // A read that overlapped a write-back may hold D1's older words, or miss a
    // page: then only seed pages the room has never seen, and change nothing else.
    // The epoch is odd while a write-back is in flight (bumped at its start
    // and its end): a read taken then may see D1 already holding the save the
    // room hasn't recorded yet, so it isn't fresh either.
    const fresh = readAtEpoch === this.writeEpoch && readAtEpoch % 2 === 0;
    const ids = new Set(pages.slice(0, maxPages).map((p) => p.id));
    for (const page of pages.slice(0, maxPages)) {
      const row = known.get(page.id);
      if (row === undefined || (fresh && row.written !== page.text)) {
        if (pageText(doc, page.id) !== page.text) setPageText(doc, page.id, page.text, "d1");
        this.store.setWritten(page.id, page.text);
        this.editors.delete(page.id);
      }
    }
    if (!fresh) return;
    const gone = [...new Set([...documentPageIds(doc), ...known.keys()])].filter((id) => !ids.has(id));
    for (const id of gone) {
      clearPage(doc, id, "d1");
      this.editors.delete(id);
    }
    if (gone.length > 0) this.store.deletePageSync(gone);
    this.store.setMeta(meta.pageIds, JSON.stringify([...ids]));
  }

  private bookPageIds(): Set<string> {
    try {
      const parsed: unknown = JSON.parse(this.store.getMeta(meta.pageIds) ?? "[]");
      return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []);
    } catch {
      return new Set();
    }
  }

  /** A socket the web app's Worker authorized and handed over, with the access it found. */
  async connect(socket: RoomSocket, bookId: string, ticket: BookRoomTicket, access: BookRoomAccess, readAtEpoch: number): Promise<void> {
    const storedBook = this.store.getMeta(meta.bookId);
    if (storedBook !== null && storedBook !== bookId) {
      socket.close(closeCodes.denied, "denied");
      this.log.log("error", "room.book_mismatch");
      return;
    }
    if (storedBook === null) this.store.setMeta(meta.bookId, bookId);
    this.reconcile(access.pages, readAtEpoch);
    const now = this.host.now();
    const state: ConnectionState = {
      ticket,
      canEdit: access.canEdit,
      editable: access.pages.filter((p) => p.editable).map((p) => p.id),
      pageId: null,
      windowStart: now,
      count: 0,
      bytes: 0,
    };
    socket.setState(state);
    this.send(socket, this.accessMessage(state));
    if (this.tooLarge()) this.send(socket, { type: "notice", code: "too_large" });
    socket.send(encodeSync({ kind: "step1", stateVector: Y.encodeStateVector(this.ensureDoc()) }));
    this.presence();
    this.store.setMeta(meta.writeBackRetries, "0");
    // Keep an earlier deadline: a new socket must never postpone the re-check of the sockets already open.
    const due = now + recheckIntervalMs;
    const current = await this.host.getAlarm();
    if (current === null || current > due) await this.host.setAlarm(due);
  }

  async message(socket: RoomSocket, data: string | ArrayBuffer | Uint8Array): Promise<void> {
    const state = socket.getState();
    if (state === null) {
      socket.close(closeCodes.sessionEnded, "session");
      return;
    }
    const size = byteLength(data);
    if (size > (typeof data === "string" ? maxControlBytes : maxSyncBytes)) {
      socket.close(closeCodes.tooLarge, "too large");
      return;
    }
    const now = this.host.now();
    const fresh = now - state.windowStart > messageWindowMs;
    const counted: ConnectionState = {
      ...state,
      windowStart: fresh ? now : state.windowStart,
      count: fresh ? 1 : state.count + 1,
      bytes: (fresh ? 0 : (state.bytes ?? 0)) + size,
    };
    socket.setState(counted);
    if (counted.count > maxMessagesPerWindow || counted.bytes > maxBytesPerWindow) {
      socket.close(closeCodes.rateLimited, "rate limited");
      this.log.log("warn", "room.rate_limited");
      return;
    }

    if (typeof data === "string") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        parsed = null;
      }
      const result = clientMessage.safeParse(parsed);
      if (!result.success || (result.data.pageId !== null && !this.bookPageIds().has(result.data.pageId))) {
        socket.close(closeCodes.invalid, "invalid");
        return;
      }
      socket.setState({ ...counted, pageId: result.data.pageId });
      this.presence();
      return;
    }

    const message = decodeSync(data instanceof Uint8Array ? data : new Uint8Array(data));
    if (message === null) {
      socket.close(closeCodes.invalid, "invalid");
      return;
    }
    const doc = this.ensureDoc();
    if (message.kind === "step1") {
      let update: Uint8Array;
      try {
        update = Y.encodeStateAsUpdate(doc, message.stateVector);
      } catch {
        socket.close(closeCodes.invalid, "invalid");
        return;
      }
      socket.send(encodeSync({ kind: "step2", update }));
      return;
    }
    if (!counted.canEdit) {
      // Someone who may only watch sends nothing but empty sync replies.
      if (isEmptyUpdate(message.update)) return;
      this.send(socket, { type: "notice", code: "read_only" });
      return;
    }
    const touched = touchedPages(doc, message.update);
    if (touched === null) {
      this.refuse(socket, "refused", "unplaceable");
      return;
    }
    // Each Yjs client writes for one person: new structs under a client
    // someone else writes with are refused (they would spend that person's
    // clocks, and Yjs would then drop their real edits as already known).
    // Checked before anything is applied, also for changes that land nowhere.
    const person = personOf(counted.ticket);
    const me = `${person.kind}:${person.id}`;
    const clients = [...writtenClients(doc, message.update)];
    if (clients.some((client) => (this.store.clientOwner(client) ?? me) !== me)) {
      this.refuse(socket, "refused", "client_not_owned");
      return;
    }
    const claim = () => {
      for (const client of clients) this.store.setClientOwner(client, me);
    };
    if (touched.size === 0) {
      claim();
      Y.applyUpdate(doc, message.update, socket);
      return;
    }
    const editable = new Set(counted.editable);
    if ([...touched].some((id) => !editable.has(id))) {
      this.refuse(socket, "refused", "page_not_editable");
      return;
    }
    if (this.tooLarge()) {
      this.refuse(socket, "too_large", "too_large");
      return;
    }
    if (overfillsPage(doc, message.update, touched, maxPageTextLength)) {
      this.refuse(socket, "page_too_long", "page_too_long");
      return;
    }
    claim();
    Y.applyUpdate(doc, message.update, socket);
  }

  /**
   * Refuse an editor's change. The sender's document already holds it, so
   * everything it sends later builds on history the room will never have
   * (refused again, or left pending by Yjs and never applied). Tell them
   * why, then close: the client stops and the app rejoins with a fresh
   * document, instead of typing on with nothing saved.
   */
  private refuse(socket: RoomSocket, code: "refused" | "too_large" | "page_too_long", reason: string): void {
    this.send(socket, { type: "notice", code });
    this.log.log("warn", "room.update_refused", { reason });
    socket.close(closeCodes.outOfStep, "out of step");
  }

  /** A socket closed. The last one out writes everything and takes a snapshot if anything changed. */
  async closed(socket: RoomSocket): Promise<void> {
    const others = this.host.sockets().filter((s) => s !== socket && s.getState() !== null);
    if (others.length > 0) {
      this.presence(socket);
      return;
    }
    await this.flush();
    if (this.store.getMeta(meta.dirty) === "1") await this.snapshot();
    else if (this.pendingWriteBacks() > 0) await this.writeBack();
    this.store.setMeta(meta.writeBackRetries, "0");
    // Someone may have connected while D1 was saving: their re-check stays.
    await this.scheduleNext();
  }

  /**
   * The next alarm, decided after any await: with sockets open, the minute
   * re-check, never later than one already set; with none, the idle retry
   * of pending write-backs (or no alarm).
   */
  private async scheduleNext(): Promise<void> {
    const open = this.host.sockets().filter((s) => s.getState() !== null);
    if (open.length === 0) {
      await this.scheduleIdle();
      return;
    }
    const due = this.host.now() + recheckIntervalMs;
    const current = await this.host.getAlarm();
    if (current === null || current > due) await this.host.setAlarm(due);
  }

  /** Pages changed in the room whose words haven't reached D1 yet. */
  private pendingWriteBacks(): number {
    return this.store.pageSync().filter((row) => row.editor !== null).length;
  }

  /**
   * Nobody is connected: no re-checks are needed, but a write-back that
   * failed (D1 unavailable, or the editor's session ended) is retried every
   * snapshot interval, a few times, so the room's words still reach D1. After
   * that it waits for the next connection.
   */
  private async scheduleIdle(): Promise<void> {
    const retries = Number(this.store.getMeta(meta.writeBackRetries) ?? 0);
    if (this.pendingWriteBacks() > 0 && retries < maxWriteBackRetries) {
      this.store.setMeta(meta.writeBackRetries, String(retries + 1));
      await this.host.setAlarm(this.host.now() + snapshotIntervalMs);
      return;
    }
    if (this.pendingWriteBacks() > 0) this.log.log("warn", "room.writeback_waiting");
    await this.host.deleteAlarm();
  }

  /**
   * The minute alarm while anyone is connected: re-check every socket
   * (closing those whose access ended), write pending changes, take a due
   * snapshot, and set the next alarm only while sockets remain.
   */
  async alarm(): Promise<void> {
    let reconciled = false;
    for (const socket of this.host.sockets()) {
      const state = socket.getState();
      if (state === null) continue;
      try {
        const readAtEpoch = this.writeEpoch;
        const access = await this.access.check(state.ticket);
        if (!reconciled) {
          this.reconcile(access.pages, readAtEpoch);
          reconciled = true;
        }
        const next: ConnectionState = { ...state, canEdit: access.canEdit, editable: access.pages.filter((p) => p.editable).map((p) => p.id) };
        socket.setState(next);
        if (next.canEdit !== state.canEdit || next.editable.join() !== state.editable.join()) this.send(socket, this.accessMessage(next));
      } catch (error) {
        this.closeFor(socket, error);
      }
    }
    await this.flush();
    if (this.store.getMeta(meta.dirty) === "1" && this.host.now() - Number(this.store.getMeta(meta.lastSnapshotAt) ?? 0) >= snapshotIntervalMs) {
      await this.snapshot();
    } else if (this.pendingWriteBacks() > 0) {
      // A write-back that failed earlier: retry it, even with no new change.
      await this.writeBack();
    }
    // This alarm has fired, so any alarm set now is the next one.
    const open = this.host.sockets().filter((s) => s.getState() !== null);
    if (open.length > 0) await this.host.setAlarm(this.host.now() + recheckIntervalMs);
    else await this.scheduleIdle();
  }

  private closeFor(socket: RoomSocket, error: unknown): void {
    if (this.errors.isSessionEnded(error)) {
      socket.close(closeCodes.sessionEnded, "session");
      return;
    }
    const reason = this.errors.denyReason(error);
    if (reason === "not_found") {
      socket.close(closeCodes.gone, "gone");
      return;
    }
    if (reason !== null) {
      socket.close(closeCodes.denied, "denied");
      return;
    }
    // Couldn't check (D1 unavailable): fail closed. The client reconnects, and its upgrade is checked afresh.
    this.log.log("error", "room.recheck_failed", { error: error instanceof Error ? error.name : "unknown" });
    socket.close(1011, "try again");
  }

  /** Write held changes to storage as one row, fold rows into the state now and then, and note the size. */
  async flush(): Promise<void> {
    if (this.pending.length === 0 && this.editors.size === 0) return;
    const doc = this.ensureDoc();
    if (this.pending.length > 0) {
      const merged = Y.mergeUpdates(this.pending);
      this.pending = [];
      if (merged.length > chunkBytes || this.store.updateCount() + 1 > compactAfterUpdates) {
        this.store.replaceState(Y.encodeStateAsUpdate(doc));
      } else {
        this.store.appendUpdate(merged);
      }
      this.store.setMeta(meta.dirty, "1");
      const size = Y.encodeStateAsUpdate(doc).length;
      const wasTooLarge = this.tooLarge();
      const nowTooLarge = size > maxDocumentBytes;
      if (nowTooLarge !== wasTooLarge) {
        this.store.setMeta(meta.tooLarge, nowTooLarge ? "1" : "0");
        if (nowTooLarge) {
          this.log.log("warn", "room.too_large", { bytes: size });
          this.broadcast(JSON.stringify({ type: "notice", code: "too_large" } satisfies ServerMessage));
        }
      }
    }
    for (const [pageId, ticket] of this.editors) this.store.setEditor(pageId, ticket);
    this.editors.clear();
  }

  /**
   * Take a version snapshot (the oldest past the limit goes), then write each
   * page changed in the room back to D1 as the person who changed it, so D1
   * stays the book the preview, print and release checks read.
   */
  async snapshot(): Promise<void> {
    await this.flush();
    const doc = this.ensureDoc();
    const now = this.host.now();
    this.store.addSnapshot(Y.encodeStateAsUpdate(doc), now);
    this.store.setMeta(meta.lastSnapshotAt, String(now));
    this.store.setMeta(meta.dirty, "0");
    await this.writeBack();
  }

  /** Write-backs run one at a time, in order, so an older save can never land in D1 after a newer one. */
  private writeChain: Promise<void> = Promise.resolve();

  private writeBack(): Promise<void> {
    const run = this.writeChain.then(() => this.writeBackNow());
    this.writeChain = run.catch(() => undefined);
    return run;
  }

  private async writeBackNow(): Promise<void> {
    const doc = this.ensureDoc();
    const connected = this.host
      .sockets()
      .map((s) => s.getState())
      .filter((s): s is ConnectionState => s !== null);
    let failed = 0;
    for (const row of this.store.pageSync()) {
      if (row.editor === null) continue;
      const text = pageText(doc, row.pageId);
      if (text === row.written) {
        this.store.setWritten(row.pageId, text);
        continue;
      }
      if (text.length > maxPageTextLength) {
        this.log.log("warn", "room.writeback_too_long");
        continue;
      }
      const candidates = [row.editor, ...connected.filter((s) => s.editable.includes(row.pageId)).map((s) => s.ticket)];
      let done = false;
      for (const ticket of candidates) {
        try {
          this.writeEpoch++;
          try {
            await this.access.writeBack(ticket, row.pageId, text);
          } finally {
            this.writeEpoch++;
          }
          // Changes that arrived while D1 was writing keep the page pending.
          if (pageText(this.ensureDoc(), row.pageId) === text && !this.editors.has(row.pageId)) this.store.setWritten(row.pageId, text);
          else this.store.setWrittenKeepEditor(row.pageId, text);
          done = true;
          break;
        } catch {
          // Next person who may change the page, if any.
        }
      }
      if (!done) failed++;
    }
    if (failed > 0) this.log.log("warn", "room.writeback_failed", { pages: failed });
  }

  /** Delete everything the room holds and close every socket: the book was deleted (the nightly wipe). */
  async wipe(): Promise<void> {
    for (const socket of this.host.sockets()) socket.close(closeCodes.gone, "gone");
    this.doc?.destroy();
    this.doc = null;
    this.pending = [];
    this.editors.clear();
    await this.host.wipeStorage();
  }

  /** Remove deleted pages from the document and from the version history (a child's pages, deleted with the child). */
  async removePages(pageIds: readonly string[]): Promise<void> {
    if (this.store.getMeta(meta.bookId) === null) return; // The room never stored anything.
    const doc = this.ensureDoc();
    for (const id of pageIds) {
      clearPage(doc, id, "purge");
      this.editors.delete(id);
    }
    this.pending = [];
    this.store.replaceState(Y.encodeStateAsUpdate(doc));
    this.store.deleteSnapshots();
    this.store.deletePageSync(pageIds);
    const remaining = [...this.bookPageIds()].filter((id) => !pageIds.includes(id));
    this.store.setMeta(meta.pageIds, JSON.stringify(remaining));
  }

  /** The version history, newest last (for the editor's version history, later). */
  snapshots(): { readonly id: number; readonly createdAt: number }[] {
    return this.store.listSnapshots();
  }
}
