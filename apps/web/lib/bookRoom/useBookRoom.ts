"use client";

import { BookRoomClient, bookRoomPath, type BookRoomState } from "@storybook-studio/book-room/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";

// The editor's way into a book's live editing room (SS-121). The page editor
// uses it for presence through `BookRoomProvider` (SS-122). The words aren't
// bound yet: that means binding each page's TipTap editor to `doc` with
// TipTap Collaboration (`field: pageRootName(pageId)`) and showing a page
// read-only unless its ID is in `state.editablePageIds`. See
// docs/live-editing.md for the mapping to the page table.
//
// Presence is the person IDs in `state.people` and the page they have open;
// show them with the names and avatars the family already sees. No chat, no
// cursors with free text, nothing else passes between people.

export interface BookRoom {
  readonly doc: Y.Doc;
  readonly state: BookRoomState;
  setPage(pageId: string | null): void;
  /** Try again after the room couldn't be opened (`state.status === "unavailable"`). */
  retry(): void;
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
  // A fresh document per book, and again whenever the room refused a change
  // (status "out_of_step": the old document holds history the room will
  // never accept). The room fills it on connect; the editor rebinds to it.
  const [generation, setGeneration] = useState(0);
  const doc = useMemo(() => {
    void bookId;
    void generation;
    // No garbage collection: the room needs the history of offline deletions to place them on a page.
    return new Y.Doc({ gc: false });
  }, [bookId, generation]);
  const [state, setState] = useState<BookRoomState>(initialState);
  const client = useRef<BookRoomClient | null>(null);
  // The notice that ended the last document (why it started again), kept until the room sends a new one.
  const carried = useRef<BookRoomState["notice"]>(null);

  useEffect(() => {
    const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
    const next = new BookRoomClient({
      url: `${scheme}//${window.location.host}${bookRoomPath(bookId)}`,
      doc,
      onChange: (changed) => {
        if (changed.notice !== null) carried.current = null;
        setState({ ...changed, notice: changed.notice ?? carried.current });
        if (changed.status === "out_of_step") {
          carried.current = changed.notice;
          setGeneration((g) => g + 1);
        }
      },
    });
    next.connect();
    client.current = next;
    return () => {
      next.destroy();
      client.current = null;
    };
  }, [bookId, doc]);

  useEffect(() => {
    carried.current = null;
  }, [bookId]);

  const setPage = useCallback((pageId: string | null) => client.current?.setPage(pageId), []);
  const retry = useCallback(() => client.current?.retry(), []);
  return { doc, state, setPage, retry };
}
