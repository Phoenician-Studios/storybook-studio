// The live co-editing Worker (SS-121). It exists to host the BookRoom Durable
// Object class: one object per book, holding the book's Yjs document. The
// web app's Worker (WebSocket upgrades) and the jobs Worker (the nightly wipe
// of deleted books' rooms) reach it through their BOOK_ROOM binding. This
// Worker has no route and workers.dev is off, so its own fetch handler is
// never reached from the internet; it answers 404 to anything that does.
// See workers/book-room/CLAUDE.md and docs/live-editing.md.

export { BookRoom } from "./room";

// Workers needs a default export with the handlers.
export default {
  async fetch(): Promise<Response> {
    return new Response(null, { status: 404 });
  },
};
