"use client";

import type { BookRoomState } from "@storybook-studio/book-room/client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useBookRoom } from "./useBookRoom";

// One connection to a book's live editing room (SS-121) while the person
// moves between the book's pages (SS-122). It sits in the pages layout, so
// going to the next page tells the room which page is open instead of
// opening a new socket (each open is an authorized upgrade and a D1 check).
//
// A page joins with `usePageInRoom(pageId)` once it has rendered, so the room
// is joined only from a page the person may read (never from "not found"),
// and left when no page of the book is open. The words still save through
// the page's own autosave: only presence comes from the room here.

interface RoomContext {
  readonly state: BookRoomState | null;
  open(pageId: string): void;
  close(pageId: string): void;
}

const Context = createContext<RoomContext | null>(null);

export function BookRoomProvider({ bookId, children }: { readonly bookId: string; readonly children: ReactNode }) {
  const [pageId, setPageId] = useState<string | null>(null);
  const [state, setState] = useState<BookRoomState | null>(null);
  const open = useCallback((id: string) => setPageId(id), []);
  // Only the page that is open may close it: on a move to another page the new page may open first.
  const close = useCallback((id: string) => setPageId((current) => (current === id ? null : current)), []);
  const value = useMemo<RoomContext>(() => ({ state: pageId === null ? null : state, open, close }), [pageId, state, open, close]);
  return (
    <Context.Provider value={value}>
      {children}
      {pageId === null ? null : <RoomConnection bookId={bookId} pageId={pageId} onState={setState} />}
    </Context.Provider>
  );
}

function RoomConnection({ bookId, pageId, onState }: { readonly bookId: string; readonly pageId: string; readonly onState: (state: BookRoomState | null) => void }) {
  const { state, setPage, retry } = useBookRoom(bookId);
  useEffect(() => setPage(pageId), [setPage, pageId]);
  useEffect(() => onState(state), [onState, state]);
  useEffect(() => () => onState(null), [onState]);
  // After the room couldn't be opened a few times in a row, the client stops asking; try again when the person comes back to the tab.
  const unavailable = state.status === "unavailable";
  useEffect(() => {
    if (!unavailable) return;
    const comeBack = () => {
      if (document.visibilityState === "visible") retry();
    };
    document.addEventListener("visibilitychange", comeBack);
    return () => document.removeEventListener("visibilitychange", comeBack);
  }, [unavailable, retry]);
  return null;
}

/**
 * Join the book's room on this page while it is shown. Returns the room's
 * state, or null until the room is joined (and outside a `BookRoomProvider`).
 */
export function usePageInRoom(pageId: string): BookRoomState | null {
  const room = useContext(Context);
  const open = room?.open;
  const close = room?.close;
  useEffect(() => {
    if (open === undefined || close === undefined) return;
    open(pageId);
    return () => close(pageId);
  }, [open, close, pageId]);
  return room?.state ?? null;
}
