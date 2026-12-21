# Live co-editing: the book room (SS-121)

One Durable Object per book holds the book's Yjs document, so two people (a parent and a child side by side, or an invited grandparent) can write in the same book at once, or take turns offline, and their changes merge without loss (product plan §4 "Live co-editing", §7 "Live co-authoring"). This page covers how the room works, who may do what in it, how it maps to the page table, and what the editor does to adopt it.

Added 2026-12-14. Positions marked **interim** follow the interim legal positions page in Confluence and are **interim, pending attorney review**.

## The pieces

| Piece | Where | What it does |
|---|---|---|
| The room | `workers/book-room` (`BookRoom` Durable Object, `idFromName(bookId)`) | Holds the book's Yjs document in its own SQLite storage, with WebSocket hibernation on. Syncs every device, checks every change, takes snapshots, writes pages back to D1 |
| The upgrade | `apps/web/worker.ts`, `apps/web/lib/bookRoom/upgrade.ts` | `GET /api/books/<bookId>/room` with `Upgrade: websocket`, on the web app's own host. Checks the session cookie and `bookRoom.join`, then forwards the upgrade to the room with a ticket |
| Data access | `@storybook-studio/db/access/book-room` (`packages/db/src/access/bookRoom/`) | `openBookRoom`, `checkBookRoomAccess`, `writeBackPageText`, `purgeDeletedBookRooms`. The room never queries D1 itself |
| Policy | `packages/policy`: `bookRoom` resource, `bookRoom.join`, `bookRoom.edit`, `bookRoom.purge` | Who may join, edit and wipe |
| Client | `@storybook-studio/book-room/client` (`BookRoomClient`), `apps/web/lib/bookRoom/useBookRoom.ts` | Keeps a `Y.Doc` in sync over one WebSocket, reconnects with backoff, reports access and presence |
| Presence (SS-122) | `apps/web/lib/bookRoom/BookRoomProvider.tsx`, `apps/web/components/editor/BookPresence.tsx`, `listBookPeople` (packages/db) | The page editor joins the room and shows who else is in the book and on which page |
| Wipe | `book_room_deletion` outbox (D1 triggers, migration 0021), the jobs Worker's `book-rooms` retention rule | Deletes a deleted book's room, or a deleted page from its room |

The web app and the jobs Worker reach the room through a `BOOK_ROOM` binding (`script_name: storybook-studio-book-room-<env>`). The book-room Worker has no route and workers.dev is off.

## Who may do what

| Action | Who | Also needs |
|---|---|---|
| `bookRoom.join` (open a socket, receive every change) | Whoever may read the book: the family's parents, its children (the family bookshelf), invited co-authors. Not staff (they review through `staffReview.viewContext`), not jobs | VPC (it is in `childDataActions`); `co_authors` consent for a co-author; the family not on legal hold |
| `bookRoom.edit` (send changes) | Whoever may work on the book: the family's parents, contributing children, invited co-authors | Same as join |
| Change one page | `page.update` on that page, decided per page when the socket opens and at every re-check. A co-author never changes a page credited to a child | |
| `bookRoom.purge` | The retention job only | |

The checks happen:

1. **At the upgrade**, in the web app's Worker: the parent session, or the child signed in under it in kid mode (`openBookRoom`). A cross-site `Origin` is refused. Any denial is a bare 404.
2. **When the room accepts the socket**: the room re-checks the ticket (`checkBookRoomAccess`), so a socket is never accepted on the web app's word alone.
3. **Every minute while sockets are open** (the room's alarm): the session must still exist, be unexpired and act as the same person (signing out, switching kid mode or another child signing in ends it), and `bookRoom.join` must still be allowed. A withdrawn consent, a legal hold, a deleted book or child, or a co-author's invitation ended closes the socket within a minute (close code 4401, 4403 or 4410). If the check itself fails (D1 unavailable), the socket is closed too (1011) and the client reconnects through a fresh upgrade.

**[ATTORNEY] Interim, pending attorney review:** a legal hold (SS-167) closes live editing for the family's books, so the held content isn't changed while the hold lasts. The parent isn't told why, as for every other hold.

## The document and the page table

**D1 is the source of truth for the book.** The `page` table holds each page's words (`page.text`), its layout, its drawing and its credits; the preview, print, the story-text filters and the release gate read D1. The room's Yjs document is the live working copy of the pages' words while people edit, and the version history.

| | D1 (`page`) | Room (Yjs document) |
|---|---|---|
| Words | `page.text`, plain text, one line per paragraph | Root `Y.XmlFragment` named `page:<page id>`, paragraphs of text (TipTap's shape) |
| Layout, drawing, narration, credits, order | Here only | Not in the document |
| Pages | Created by `createOutlinePages` (SS-70), deleted by the deletion paths | Follows D1: a page is seeded when the room first sees it, emptied when D1 no longer has it |

How they stay in step:

- **Seeding.** When the room opens and at every re-check, it compares each page in D1 with the text it last wrote or read for that page (`page_sync`). A page the room hasn't seen is seeded from `page.text`. If `page.text` changed outside the room (for example an editor that still saves through `updatePageText`), the room takes D1's words: D1 wins.
- **Write-back.** When the room takes a snapshot (at most every 10 minutes while someone edits, and when the last person leaves), every page changed in the room since its last write-back is written to D1 with `writeBackPageText`, which calls `updatePageText` as the person who last changed that page: `page.update`, the story-text filter (SS-106), `text_updated_at` and the book's last-edited time, exactly as a save from the editor. If that person's session has ended, another connected person who may change the page is used; if no one can, the page waits for the next snapshot. The room refuses a change that would take a page past 2,000 characters (notice `page_too_long`), the same cap as `updatePageText`, so every page it holds can be written back.
- **Deleted pages and books.** D1 triggers queue every deleted `book` and `page` (whatever deleted it) in `book_room_deletion`. The nightly `book-rooms` rule wipes a deleted book's room, or removes a deleted page from the document and drops every snapshot (which held its words). A room that wakes up and finds a page gone from D1 empties it at once too.

## The protocol

Binary frames are Yjs sync messages (the y-protocols sync framing: step 1, step 2, update). Text frames are JSON, validated with zod on both ends (`src/core/protocol.ts`):

| From | Message | Meaning |
|---|---|---|
| Client | `{ "type": "presence", "pageId": <a page of the book> \| null }` | Which page this person has open. Anything else closes the socket (4400) |
| Room | `{ "type": "access", "you", "canEdit", "editablePageIds" }` | On connect, and whenever it changes |
| Room | `{ "type": "presence", "people": [{ "person": { "kind", "id" }, "pageId" }] }` | Who is in the book: parent and child-profile IDs the family already sees credited; the app shows their names and avatars |
| Room | `{ "type": "notice", "code": "read_only" \| "too_large" \| "page_too_long" \| "refused" \| "rate_limited" }` | A change was refused, or the book is full |

**Kid-safe by construction:** there is no awareness protocol, no free text, no labelled cursors, no chat. The room refuses any change that touches a root that isn't a page of the book, touches a page the sender may not change, or doesn't fit the editor's schema (paragraphs of text: no attributes, marks, raw values, subdocuments). So the document can't carry messages between people outside the book's own words, and those words go through the story-text filter on write-back. Each Yjs client ID is bound to the person who first writes with it (`client_owner`, IDs only), so nobody can write under another person's client and have that person's next edits dropped as already known. An offline edit inside a paragraph someone else deleted meanwhile lands nowhere (Yjs integrates it as garbage) and doesn't block the rest of that device's changes.

## Limits (Workers Free plan)

The room stays inside the Workers Free plan: Durable Objects with the SQLite backend only (`new_sqlite_classes`); 100,000 requests a day (incoming WebSocket messages count 20 to 1); 13,000 GB-s of duration a day; 100,000 SQLite rows written a day; 5 GB stored in all. Hibernation means an idle room costs no duration. No Cron Triggers were added (the account is near the free plan's 5): the wipe runs in the existing nightly retention sweep.

| Limit | Value | Why |
|---|---|---|
| Message size | Sync messages up to the document cap (2 MB + 64 KB); control messages 4 KB | A device back from long offline editing sends everything in one sync reply |
| Bytes per socket | 2 × the sync cap per 10 s, then closed (4429) | Bounds what one socket can push |
| Messages per socket | 300 per 10 s, then closed (4429) | Protects the day's request budget |
| Writes | One SQLite row per 2 s of changes; folded into the state every 50 rows | Rows written, not one per keystroke |
| Document size | 2 MB, then read-only with a notice | Storage |
| Snapshots | At most 50 per book (`retentionPeriods.bookRoomSnapshots`), one every 10 minutes of editing at most | Bounded version history (interim) |
| Re-check | Every 60 s while sockets are open | Revocation within a minute |

## Retention

Retention schedule row `live_editing` (packages/policy `retention.ts`, direct notice `direct-notice-2026-12-interim-10`): the live copy of a book's words and its saved versions are kept as long as the book, only the 50 most recent versions, and deleted with the book, the page or the child they belong to, within a day. Families on legal hold keep their rooms until the hold ends. **[ATTORNEY] Interim, pending attorney review:** the 50-version cap and the one-day wipe.

## For the editor (integration points)

The editor adopts the room step by step. Presence (step 4) is in since SS-122; the words (steps 1 to 3) still save through the page's own autosave, and no ticket binds them to the room yet.

1. `const { doc, state, setPage } = useBookRoom(bookId)` (`apps/web/lib/bookRoom/useBookRoom.ts`) in the book editor. The hook's `Y.Doc` is created with `{ gc: false }`, and `BookRoomClient` refuses any other: the room only accepts history it can place on a page, so deleted offline content must stay as tombstones, not GC ranges.
2. Bind each page's TipTap editor to `doc` with TipTap Collaboration, `field: pageRootName(pageId)` (`@storybook-studio/book-room/client`), and drop the page's own text autosave (`updatePageText` through the server action) while the room is connected: the room writes back.
3. Make a page read-only unless `state.editablePageIds` includes it; show a gentle message for `state.notice`.
   - When the room refuses an editor's change, it sends the notice and closes the socket with 4409: the sender's document now holds history the room will never accept, so every later change would be refused or left pending. The client stops (`status: "out_of_step"`) and `useBookRoom` starts again with a fresh `doc`, which the editor rebinds to. The refused words are lost; the notice says why.
   - After 8 failed opens in a row (a refused upgrade is a bare 404, so the browser can't tell it from being offline), the client stops (`status: "unavailable"`) instead of asking the server every 30 s. Call `retry()` when the person comes back to the tab or taps "Try again".
4. Call `setPage(pageId)` when a page opens; show `state.people` with the names and avatars the family already sees ("Dad is on page 4"). **Done (SS-122):**
   - `app/(editor)/books/[bookId]/pages/layout.tsx` wraps the book's pages in `BookRoomProvider`, which holds one `useBookRoom` while the person moves from page to page (each open is an authorized upgrade, so a page change only sends `setPage`). It connects only once a page has rendered and called `usePageInRoom(pageId)`, so a "not found" page never opens a socket, and leaves when no page of the book is open. After the client gives up (`unavailable`), it retries when the tab becomes visible again.
   - The page loads the names with `listBookPeople` (`book.read`): children by nickname and avatar, grown-ups by first name. The book's people (the family's parents and everyone with a role on it) are named to everyone who may read it; the family's other children only to the family, so an invited co-author never learns a nickname the book doesn't show. Someone the page has no name for is "Someone".
   - `BookPresence` shows "Kid A is on page 4", "… is on this page too" or "… is in the book", with the child's avatar or a grown-up icon and "Hear it", in a polite live region. Nothing when alone, connecting or unavailable.
   - A staff view (SS-190) loads no names and renders no presence: it never joins a room.
   - Presence is never stored: the room keeps the open page in each socket's attachment only (a room test checks its SQLite is unchanged by presence), and it goes when the socket closes.
5. Page version history is in D1 since SS-76 ([version-history.md](version-history.md)): the room's write-back goes through `updatePageText`, which saves versions, and a restore changes `page.text` in D1, which the room takes at its next re-check (D1 wins). The room's own snapshots are stored (`RoomStore.readSnapshot`) but nothing reads them yet.

Local development: `npm run dev` (next dev) doesn't serve the upgrade. Use `npm run build:worker && npm run preview` with the book-room Worker running in `wrangler dev` alongside.
