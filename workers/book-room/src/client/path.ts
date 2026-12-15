/**
 * The path of a book's room on the web app's own host (SS-121). The web app's
 * Worker answers the WebSocket upgrade there, with the session cookie, and
 * forwards it to the book's Durable Object.
 */
export function bookRoomPath(bookId: string): string {
  return `/api/books/${encodeURIComponent(bookId)}/room`;
}

/** The book ID in a room path, or null when the path isn't one. */
export function bookIdFromRoomPath(pathname: string): string | null {
  const match = /^\/api\/books\/([A-Za-z0-9-]{1,64})\/room$/.exec(pathname);
  return match?.[1] ?? null;
}
