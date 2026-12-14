# workers/book-room/CLAUDE.md

Live co-editing (SS-121): one Durable Object per book holding the book's Yjs document, with WebSocket hibernation, SQLite storage and bounded version snapshots. The root `CLAUDE.md` rules apply here in full. How it fits together, and the mapping to the page table: [docs/live-editing.md](../../docs/live-editing.md).

## Layout

| Path | What |
|---|---|
| `src/index.ts` | Worker entry: exports the `BookRoom` class; its own fetch answers 404 (no route, workers.dev off) |
| `src/room.ts` | The Durable Object: accepts the upgrade the web app forwards (ticket validated with zod, re-checked through `@storybook-studio/db/access/book-room`), the hibernation handlers, the alarm, and the `wipe` / `removePages` RPC for the retention job |
| `src/core/room.ts` | `RoomCore`: the room's logic without the runtime (tested in Node): sync, per-page refusals, presence, rate and size limits, the minute re-check, flushes, snapshots, the write-back to D1, wipe and page removal |
| `src/core/document.ts` | The document's shape (one `Y.XmlFragment` per page, `page:<id>`) and `touchedPages`, the check that every change only touches pages the sender may edit and fits the editor's schema |
| `src/core/store.ts` | The object's own SQLite tables (state, updates, snapshots, page sync) |
| `src/core/protocol.ts` | The wire protocol, shared with the client: Yjs sync messages (binary) and zod-validated control messages (text) |
| `src/core/limits.ts` | Size, rate, flush, re-check and snapshot limits (free-plan budget) |
| `src/client/` | `@storybook-studio/book-room/client`: `BookRoomClient` (browser), `bookRoomPath`. The web app's hook is `apps/web/lib/bookRoom/useBookRoom.ts` |
| `wrangler.jsonc` | Per environment: the class (`new_sqlite_classes`), the D1 binding (the web app's database). No route, no crons |
| `test/` | Room, document and protocol tests (node:sqlite, real Yjs docs on simulated devices) and the wrangler config check |

## Rules

- **No D1 here.** The room calls `@storybook-studio/db/access/book-room` (`checkBookRoomAccess`, `writeBackPageText`), which authorizes through the policy layer. Its own SQLite (`ctx.storage.sql`) holds only the room's document.
- **Every socket is authorized and re-checked.** The web app's Worker authorizes `bookRoom.join` at the upgrade; the room re-checks the ticket before accepting, and every minute while sockets are open (alarm). A session that ended, a revoked consent, a legal hold, a deleted book or child closes the socket. Never accept a socket without a check, and never widen what a ticket can do.
- **Changes are checked per page.** `touchedPages` must place every change on a page the sender may edit (`page.update` per page, so a co-author never changes a child's page). Anything that doesn't fit the editor's schema (paragraphs of text), or would take a page past `maxPageTextLength`, is refused. A refused editor's change closes the socket (4409, out of step) so the client starts again with a fresh document instead of typing on unsaved. Widen the schema in `document.ts` only together with the editor, in review. New structs are accepted only under a Yjs client the sender owns (bound on first write, `client_owner`); the client's `Y.Doc` must be created with `{ gc: false }`.
- **Kid-safe.** No awareness protocol, no free text between people, no cursors with labels: presence is person IDs and the page they have open. No chat, ever.
- **No content in logs.** Log event names, counts and error class names only.
- **Retention.** Snapshots are capped (`retentionPeriods.bookRoomSnapshots`). The room is wiped with its book and trimmed when a page is deleted (the `book_room_deletion` outbox and the jobs Worker's `book-rooms` rule). A new kind of stored data needs a retention row first.
- **Free plan.** SQLite-backed class only (`new_sqlite_classes`), no Cron Triggers (the jobs Worker's sweep does the wipe), writes batched (`flushDelayMs`). Keep within the limits in `src/core/limits.ts`; never enable a paid product.

## Commands (run from the repo root)

| Task | Command |
|---|---|
| Tests | `npm test --workspace workers/book-room` |
| Dry-run bundle for every environment | `npm run check:worker` |
| Deploy | CI only (`.github/workflows/deploy.yml`), before the web app and the jobs Worker |
