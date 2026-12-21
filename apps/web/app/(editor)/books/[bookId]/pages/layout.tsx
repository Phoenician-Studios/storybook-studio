import type { ReactNode } from "react";
import { BookRoomProvider } from "@/lib/bookRoom/BookRoomProvider";

// Around a book's pages (SS-122): one connection to the book's live editing
// room while the person moves from page to page. Nothing is loaded here and
// nothing connects until a page has rendered for someone who may read it
// (`usePageInRoom`); the room's own upgrade authorizes every socket.
export default async function BookPagesLayout({ children, params }: { children: ReactNode; params: Promise<{ bookId: string }> }) {
  const { bookId } = await params;
  return <BookRoomProvider bookId={bookId}>{children}</BookRoomProvider>;
}
