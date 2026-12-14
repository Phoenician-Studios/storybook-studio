"use client";

import { BookRoomClient, bookRoomPath, type BookRoomState } from "@storybook-studio/book-room/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";

// The editor's way into a book's live editing room (SS-121). Not wired into
// the editor yet: the editor adopts it in its own ticket, by binding each
// page's TipTap editor to `doc` with TipTap Collaboration
// (`field: pageRootName(pageId)`), calling `setPage` when a page opens, and
// showing a page read-only unless its ID is in `state.editablePageIds`. See
// docs/live-editing.md for the mapping to the page table.
//
// Presence is the person IDs in `state.people` and the page they have open;
// show them with the names and avatars the family already sees. No chat, no
// cursors with free text, nothing else passes between people.

export interface BookRoom {
  readonly doc: Y.Doc;
  readonly state: BookRoomState;
  setPage(pageId: string | null): void;
}

const initialState: BookRoomState = {
  status: "connecting",
  synced: false,
  you: null,
  canEdit: false,
  editablePageIds: [],
  people: [],
  notice: null,
};

/** Join a book's room for as long as the component is mounted. */
export function useBookRoom(bookId: string): BookRoom {
  // A fresh document per book; the room fills it on connect.
  const doc = useMemo(() => {
    void bookId;
    // No garbage collection: the room needs the history of offline deletions to place them on a page.
    return new Y.Doc({ gc: false });
  }, [bookId]);
  const [state, setState] = useState<BookRoomState>(initialState);
  const client = useRef<BookRoomClient | null>(null);

  useEffect(() => {
    const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
    const next = new BookRoomClient({ url: `${scheme}//${window.location.host}${bookRoomPath(bookId)}`, doc, onChange: setState });
    next.connect();
    client.current = next;
    return () => {
      next.destroy();
      client.current = null;
    };
  }, [bookId, doc]);

  const setPage = useCallback((pageId: string | null) => client.current?.setPage(pageId), []);
  return { doc, state, setPage };
}
