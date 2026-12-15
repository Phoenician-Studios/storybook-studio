import * as Y from "yjs";
import type { BookRoomTicket } from "@storybook-studio/db/access/book-room";
import { chunkBytes, maxSnapshots } from "./limits";

// The room's own storage (SS-121): the Durable Object's SQLite database
// (`ctx.storage.sql`), one per book. Never D1. Tables:
//
//   meta        a few keys: the book ID, when the last snapshot was taken,
//               whether anything changed since
//   doc_state   the document's compacted state, in chunks
//   doc_update  changes since the last compaction, one row per flush
//               (a couple of seconds of typing), not per keystroke
//   snapshot    the version history: full states, at most `maxSnapshots`
//   page_sync   per page: the words last written to D1, and who changed
//               the page since (the ticket, IDs only), for the write-back
//   client_owner which person writes with each Yjs client ID (IDs only)
//
// Everything here is the book's content and goes with the book: the room is
// wiped whole when the book is deleted, and a deleted page is removed from the
// document and every snapshot (retention schedule row `live_editing`).

export type SqlValue = string | number | null | ArrayBuffer | Uint8Array;

/** The part of the Durable Object SQL API the store uses (`SqlStorage`); node:sqlite in tests. */
export interface SqlRunner {
  exec(query: string, ...bindings: SqlValue[]): { toArray(): Record<string, SqlValue>[] };
}

export interface SnapshotInfo {
  readonly id: number;
  readonly createdAt: number;
}

export interface PageSyncRow {
  readonly pageId: string;
  /** The words D1 holds for the page, as the room last wrote or read them. */
  readonly written: string;
  /** Who changed the page in the room since, or null. */
  readonly editor: BookRoomTicket | null;
}

function bytes(value: SqlValue | undefined): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  throw new Error("Expected a BLOB");
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function chunks(data: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i < data.length; i += chunkBytes) out.push(data.subarray(i, i + chunkBytes));
  return out.length === 0 ? [new Uint8Array(0)] : out;
}

function parseTicket(value: SqlValue | undefined): BookRoomTicket | null {
  if (typeof value !== "string") return null;
  try {
    return JSON.parse(value) as BookRoomTicket;
  } catch {
    return null;
  }
}

export class RoomStore {
  constructor(private readonly sql: SqlRunner) {
    sql.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS doc_state (part INTEGER PRIMARY KEY, data BLOB NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS doc_update (seq INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL)`);
    sql.exec(
      `CREATE TABLE IF NOT EXISTS snapshot (id INTEGER NOT NULL, part INTEGER NOT NULL, created_at INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (id, part))`,
    );
    sql.exec(`CREATE TABLE IF NOT EXISTS page_sync (page_id TEXT PRIMARY KEY, written TEXT NOT NULL, editor TEXT)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS client_owner (client INTEGER PRIMARY KEY, person TEXT NOT NULL)`);
  }

  getMeta(key: string): string | null {
    const [row] = this.sql.exec(`SELECT value FROM meta WHERE key = ?`, key).toArray();
    return typeof row?.value === "string" ? row.value : null;
  }

  setMeta(key: string, value: string): void {
    this.sql.exec(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, key, value);
  }

  /** The stored document: the compacted state and every update since, as one update. */
  loadDocument(): Uint8Array[] {
    const state = this.sql.exec(`SELECT data FROM doc_state ORDER BY part`).toArray().map((r) => bytes(r.data));
    const updates = this.sql.exec(`SELECT data FROM doc_update ORDER BY seq`).toArray().map((r) => bytes(r.data));
    return [...(state.length > 0 ? [concat(state)] : []), ...updates];
  }

  /** Append a flushed update; a large one is folded straight into the state by the caller instead. */
  appendUpdate(update: Uint8Array): void {
    this.sql.exec(`INSERT INTO doc_update (data) VALUES (?)`, update);
  }

  updateCount(): number {
    const [row] = this.sql.exec(`SELECT count(*) AS n FROM doc_update`).toArray();
    return Number(row?.n ?? 0);
  }

  /** Replace the stored document with one compacted state. */
  replaceState(state: Uint8Array): void {
    this.sql.exec(`DELETE FROM doc_update`);
    this.sql.exec(`DELETE FROM doc_state`);
    chunks(state).forEach((part, i) => this.sql.exec(`INSERT INTO doc_state (part, data) VALUES (?, ?)`, i, part));
  }

  /** Store a snapshot and drop the oldest past `maxSnapshots`. */
  addSnapshot(state: Uint8Array, createdAt: number): number {
    const [row] = this.sql.exec(`SELECT coalesce(max(id), 0) + 1 AS id FROM snapshot`).toArray();
    const id = Number(row?.id ?? 1);
    chunks(state).forEach((part, i) => this.sql.exec(`INSERT INTO snapshot (id, part, created_at, data) VALUES (?, ?, ?, ?)`, id, i, createdAt, part));
    this.sql.exec(`DELETE FROM snapshot WHERE id NOT IN (SELECT DISTINCT id FROM snapshot ORDER BY id DESC LIMIT ?)`, maxSnapshots);
    return id;
  }

  listSnapshots(): SnapshotInfo[] {
    return this.sql
      .exec(`SELECT id, min(created_at) AS created_at FROM snapshot GROUP BY id ORDER BY id`)
      .toArray()
      .map((r) => ({ id: Number(r.id), createdAt: Number(r.created_at) }));
  }

  /** A snapshot as a Y.Doc, for reading or restoring a page (the version history UI is the editor's). */
  readSnapshot(id: number): Y.Doc | null {
    const parts = this.sql.exec(`SELECT data FROM snapshot WHERE id = ? ORDER BY part`, id).toArray();
    if (parts.length === 0) return null;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, concat(parts.map((r) => bytes(r.data))));
    return doc;
  }

  deleteSnapshots(): void {
    this.sql.exec(`DELETE FROM snapshot`);
  }

  pageSync(): PageSyncRow[] {
    return this.sql
      .exec(`SELECT page_id, written, editor FROM page_sync`)
      .toArray()
      .map((r) => ({ pageId: String(r.page_id), written: String(r.written), editor: parseTicket(r.editor) }));
  }

  setWritten(pageId: string, written: string): void {
    this.sql.exec(
      `INSERT INTO page_sync (page_id, written, editor) VALUES (?, ?, NULL) ON CONFLICT (page_id) DO UPDATE SET written = excluded.written, editor = NULL`,
      pageId,
      written,
    );
  }

  /** Record what reached D1 but keep the page pending (it changed again meanwhile). */
  setWrittenKeepEditor(pageId: string, written: string): void {
    this.sql.exec(`UPDATE page_sync SET written = ? WHERE page_id = ?`, written, pageId);
  }

  setEditor(pageId: string, editor: BookRoomTicket): void {
    this.sql.exec(`UPDATE page_sync SET editor = ? WHERE page_id = ?`, JSON.stringify(editor), pageId);
  }

  /** Who writes with a Yjs client ID (a person key, or "room" for the room's own doc), or null if nobody yet. */
  clientOwner(client: number): string | null {
    const [row] = this.sql.exec(`SELECT person FROM client_owner WHERE client = ?`, client).toArray();
    return typeof row?.person === "string" ? row.person : null;
  }

  setClientOwner(client: number, person: string): void {
    this.sql.exec(`INSERT INTO client_owner (client, person) VALUES (?, ?) ON CONFLICT (client) DO NOTHING`, client, person);
  }

  deletePageSync(pageIds: readonly string[]): void {
    for (const id of pageIds) this.sql.exec(`DELETE FROM page_sync WHERE page_id = ?`, id);
  }
}
