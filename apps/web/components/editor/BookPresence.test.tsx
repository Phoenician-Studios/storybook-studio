// @vitest-environment jsdom
import type { BookRoomState } from "@storybook-studio/book-room/client";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useEffect, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Presence on the page editor (SS-122): one room connection for the book's
// pages, which page is open, and the names shown. The room itself (who may
// join, presence kept with each socket and never stored) is tested in
// workers/book-room. Synthetic names and IDs only.

const connecting: BookRoomState = { status: "connecting", synced: false, you: null, canEdit: false, editablePageIds: [], people: [], notice: null };
let roomState = connecting;
const listeners = new Set<() => void>();
const setPage = vi.fn();
const retry = vi.fn();
const joins = { opened: 0, closed: 0, bookIds: [] as string[] };

function setRoomState(next: Partial<BookRoomState>) {
  roomState = { ...roomState, ...next };
  act(() => {
    for (const listener of listeners) listener();
  });
}

vi.mock("@/lib/bookRoom/useBookRoom", () => ({
  useBookRoom: (bookId: string) => {
    useEffect(() => {
      joins.opened++;
      joins.bookIds.push(bookId);
      return () => {
        joins.closed++;
      };
    }, [bookId]);
    const state = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => roomState,
    );
    return { doc: null, state, setPage, retry };
  },
}));

const { BookRoomProvider } = await import("@/lib/bookRoom/BookRoomProvider");
const { BookPresence } = await import("./BookPresence");

const names = [
  { kind: "child", id: "child-a", name: "Kid A", avatar: "avatar-fox" },
  { kind: "parent", id: "parent-a", name: "Testdad", avatar: null },
] as const;
const pageNumbers = { "page-1": 1, "page-2": 2, "page-4": 4 };
const kidA = { kind: "child", id: "child-a" } as const;
const grownUp = { kind: "parent", id: "parent-a" } as const;

function editorOn(pageId: string) {
  return (
    <BookRoomProvider bookId="book-a">
      <BookPresence pageId={pageId} names={names} pageNumbers={pageNumbers} />
    </BookRoomProvider>
  );
}

beforeEach(() => {
  roomState = connecting;
  listeners.clear();
  setPage.mockReset();
  retry.mockReset();
  joins.opened = 0;
  joins.closed = 0;
  joins.bookIds = [];
});

afterEach(() => cleanup());

describe("BookPresence (SS-122)", () => {
  it("joins the book's room from the page and says which page is open", () => {
    render(editorOn("page-1"));
    expect(joins).toMatchObject({ opened: 1, bookIds: ["book-a"] });
    expect(setPage).toHaveBeenLastCalledWith("page-1");
  });

  it("names the others and their page, never the person looking, with an avatar or the grown-up icon", () => {
    const { container } = render(editorOn("page-1"));
    setRoomState({ status: "connected", synced: true, you: kidA, people: [{ person: kidA, pageId: "page-1" }, { person: grownUp, pageId: "page-4" }] });
    const list = screen.getByRole("region", { name: "Who else is here" });
    expect(list.textContent).toContain("Testdad is on page 4");
    expect(list.textContent).not.toContain("Kid A");
    expect(container.querySelectorAll("svg[aria-hidden='true']").length).toBeGreaterThan(0);

    setRoomState({ you: grownUp });
    expect(screen.getByRole("region", { name: "Who else is here" }).textContent).toContain("Kid A is on this page too");
  });

  it("shows nothing while alone, connecting or after the room couldn't be opened", () => {
    render(editorOn("page-1"));
    expect(screen.queryByRole("region", { name: "Who else is here" })).toBeNull();
    setRoomState({ status: "connected", synced: true, you: kidA, people: [{ person: kidA, pageId: "page-1" }] });
    expect(screen.queryByRole("region", { name: "Who else is here" })).toBeNull();
    setRoomState({ status: "unavailable", people: [] });
    expect(screen.queryByRole("region", { name: "Who else is here" })).toBeNull();
  });

  it("keeps one connection while the person moves to another page, and leaves when no page is open", () => {
    const { rerender, unmount } = render(editorOn("page-1"));
    // A new page is a new page component under the same layout.
    rerender(
      <BookRoomProvider bookId="book-a">
        <BookPresence key="page-2" pageId="page-2" names={names} pageNumbers={pageNumbers} />
      </BookRoomProvider>,
    );
    expect(joins).toMatchObject({ opened: 1, closed: 0 });
    expect(setPage).toHaveBeenLastCalledWith("page-2");
    unmount();
    expect(joins.closed).toBe(1);
  });

  it("tries again when the person comes back to the tab after the room couldn't be opened", () => {
    render(editorOn("page-1"));
    setRoomState({ status: "unavailable" });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("doesn't connect outside the pages layout", () => {
    render(<BookPresence pageId="page-1" names={names} pageNumbers={pageNumbers} />);
    expect(joins.opened).toBe(0);
    expect(screen.queryByRole("region")).toBeNull();
  });
});
