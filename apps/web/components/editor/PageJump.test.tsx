// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
// Shows what Next.js would prefetch: `null` is its default, `false` is never.
vi.mock("next/link", () => ({
  default: ({ prefetch, ...link }: ComponentProps<"a"> & { prefetch?: boolean | null }) => <a data-prefetch={String(prefetch)} {...link} />,
}));

const { PageJump } = await import("./PageJump");
const { registerPendingSave } = await import("@/lib/editor/pendingSaves");

afterEach(() => {
  cleanup();
  push.mockReset();
});

const numbers = () => within(screen.getByRole("list", { name: "Go to a page" }));

describe("PageJump (SS-245)", () => {
  it("links every page of the book but the open one, which it marks", () => {
    render(<PageJump bookId="book a" number={2} pageCount={32} />);
    expect(numbers().getAllByRole("listitem")).toHaveLength(32);
    expect(numbers().getAllByRole("link")).toHaveLength(31);
    expect(screen.getByRole("link", { name: "Page 32" }).getAttribute("href")).toBe("/books/book%20a/pages/32");
    expect(numbers().queryByRole("link", { name: "Page 2" })).toBeNull();
    expect(document.querySelector('[aria-current="page"]')?.textContent).toBe("Page 2");
  });

  it("has no way back from the first page, and none on from the last", () => {
    const { rerender } = render(<PageJump bookId="book-a" number={1} pageCount={3} />);
    expect(screen.queryByRole("link", { name: "Back a page" })).toBeNull();
    expect(screen.getByRole("link", { name: "Next page" })).toBeTruthy();
    rerender(<PageJump bookId="book-a" number={3} pageCount={3} />);
    expect(screen.getByRole("link", { name: "Back a page" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Next page" })).toBeNull();
  });

  it("prefetches a page number only once someone points at it", () => {
    render(<PageJump bookId="book-a" number={1} pageCount={12} />);
    const nine = screen.getByRole("link", { name: "Page 9" });
    expect(nine.dataset.prefetch).toBe("false");
    fireEvent.focus(nine);
    expect(nine.dataset.prefetch).toBe("null");
    expect(screen.getByRole("link", { name: "Page 8" }).dataset.prefetch).toBe("false");
  });

  it("lets the last save land before it leaves", async () => {
    let land: (saved: boolean) => void = () => {};
    const unregister = registerPendingSave(() => new Promise<boolean>((resolve) => (land = resolve)));
    render(<PageJump bookId="book-a" number={1} pageCount={12} />);
    fireEvent.click(screen.getByRole("link", { name: "Page 9" }));
    expect(push).not.toHaveBeenCalled();
    await act(async () => land(true));
    expect(push).toHaveBeenCalledWith("/books/book-a/pages/9");
    unregister();
  });
});
