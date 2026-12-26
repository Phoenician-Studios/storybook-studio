// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerPendingSave } from "@/lib/editor/pendingSaves";

// The menus (SS-243): which part of a book is marked, who gets which parts,
// and that leaving never loses or waits long for a save. Synthetic data only.

let pathname = "/books/book-a/plan";
const push = vi.fn();
vi.mock("next/navigation", () => ({ usePathname: () => pathname, useRouter: () => ({ push }) }));
const { BookNav } = await import("./BookNav");

beforeEach(() => push.mockReset());
afterEach(cleanup);

const marked = () => screen.getAllByRole("link").flatMap((l) => (l.hasAttribute("aria-current") ? [[l.textContent, l.getAttribute("aria-current")]] : []));

describe("BookNav", () => {
  it.each([
    ["/books/book-a/plan", "Plan", "page"],
    ["/books/book-a/pages/1", "Pages", "page"],
    ["/books/book-a/pages/7", "Pages", "true"],
    ["/books/book-a/read", "Preview", "true"],
    ["/books/book-a/preview", "Checks", "page"],
    ["/books/book-a/share", "Checks", "true"],
    ["/books/book-a/people", "People", "page"],
  ])("%s marks %s only", (path, label, current) => {
    pathname = path;
    render(<BookNav viewer="parent" />);
    expect(marked()).toEqual([[label, current]]);
  });

  it("marks nothing on a page that is no part of it, and shows nothing outside a book", () => {
    pathname = "/books/book-a/delete";
    render(<BookNav viewer="parent" />);
    expect(marked()).toEqual([]);
    cleanup();
    for (const path of ["/family", "/planner", "/editor"]) {
      pathname = path;
      expect(render(<BookNav viewer="parent" />).container.innerHTML).toBe("");
    }
  });

  it("offers a child only the child's parts", () => {
    pathname = "/books/book-a/read";
    render(<BookNav viewer="child" />);
    expect(screen.getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual(["plan", "pages/1", "cover", "flipbook"].map((p) => `/books/book-a/${p}`));
    expect(marked()).toEqual([["See it", "true"]]);
  });
});

describe("SaveFirstLink", () => {
  it("waits for the save, says it is busy, then goes", async () => {
    pathname = "/books/book-a/plan";
    let land: (ok: boolean) => void = () => {};
    const unregister = registerPendingSave(() => new Promise<boolean>((resolve) => (land = resolve)));
    render(<BookNav viewer="parent" />);
    const cover = screen.getByRole("link", { name: "Cover" });
    fireEvent.click(cover);
    expect(cover.getAttribute("aria-busy")).toBe("true");
    expect(push).not.toHaveBeenCalled();
    await act(async () => land(true));
    expect(push.mock.calls).toEqual([["/books/book-a/cover"]]);
    expect(cover.hasAttribute("aria-busy")).toBe(false);
    unregister();
  });

  it("leaves a new-tab click alone while there is something to save", () => {
    const unregister = registerPendingSave(async () => true);
    render(<BookNav viewer="parent" />);
    const cover = screen.getByRole("link", { name: "Cover" });
    const click = createEvent.click(cover, { ctrlKey: true });
    fireEvent(cover, click);
    expect(click.defaultPrevented).toBe(false);
    expect(push).not.toHaveBeenCalled();
    unregister();
  });
});
