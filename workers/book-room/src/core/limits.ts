import { retentionPeriods } from "@storybook-studio/policy";

// The room's limits (SS-121). They keep one book inside the Workers Free plan
// (Durable Objects, SQLite backend: 100,000 requests a day, where 20 incoming
// WebSocket messages count as one; 13,000 GB-s of duration a day; 100,000
// SQLite rows written a day; 5 GB stored in all) and keep any one family from
// using up the account's share. See docs/live-editing.md.

/** Largest WebSocket message the room accepts. A typing update is a few dozen bytes; a pasted page a few KB. */
export const maxMessageBytes = 64 * 1024;

/** Largest stored document (the encoded Yjs state). Past it the room turns read-only and says so. */
export const maxDocumentBytes = 2 * 1024 * 1024;

/** Messages one socket may send per window before the room closes it (4429). */
export const maxMessagesPerWindow = 300;
export const messageWindowMs = 10_000;

/**
 * Changes are held in memory this long and written as one SQLite row, so
 * typing costs one row write every couple of seconds, not one per keystroke.
 */
export const flushDelayMs = 2_000;

/** Pending update rows folded into the stored state once there are this many. */
export const compactAfterUpdates = 50;

/** Bytes per stored BLOB row: well under the SQLite-backed Durable Object's per-row limit. */
export const chunkBytes = 256 * 1024;

/**
 * While anyone is connected the room wakes this often (an alarm) to re-check
 * every socket's access (signed out, consent withdrawn, legal hold, book or
 * child deleted), write pending changes and take a due snapshot.
 */
export const recheckIntervalMs = 60_000;

/** Version snapshots kept (retention schedule row `live_editing`), and how often one is taken while people edit. */
export const maxSnapshots = retentionPeriods.bookRoomSnapshots;
export const snapshotIntervalMs = retentionPeriods.bookRoomSnapshotMinutes * 60_000;

/** A page's words longer than this aren't written back to D1 (the same cap as `updatePageText`). */
export const maxPageTextLength = 2000;

/** At most this many pages in a room (the longest book is 24 story pages plus front matter). */
export const maxPages = 64;
