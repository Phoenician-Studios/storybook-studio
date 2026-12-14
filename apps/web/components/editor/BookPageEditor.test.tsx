// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The server actions are replaced: this checks the wiring, not the data layer
// (tested in their own authz tests).
const keepOriginalDrawingAction = vi.fn();
vi.mock("@/lib/aiVersions/actions", () => ({ keepOriginalDrawingAction: (input: unknown) => keepOriginalDrawingAction(input) }));
vi.mock("@/lib/editor/pageActions", () => ({ savePageTextAction: vi.fn(), savePageLayoutAction: vi.fn() }));
vi.mock("@/lib/editor/drawingActions", () => ({ startDrawingUploadAction: vi.fn(), setPageDrawingAction: vi.fn() }));

const { BookPageEditor } = await import("./BookPageEditor");

afterEach(cleanup);

const page = {
  bookId: "book-a",
  pageId: "page-1",
  number: 2,
  pageCount: 12,
  layout: "picture_top",
  text: "",
  aiPicture: { imageUrl: "/media/ai-1", label: { text: "Polished with an AI helper", kidText: "AI helper" } },
} as const;

describe("BookPageEditor", () => {
  it("shows the AI version chosen for the book, and 'Use my drawing' brings the child's own back", async () => {
    keepOriginalDrawingAction.mockResolvedValue({ ok: true, picture: { pageId: "page-1", originalImageUrl: null, versions: [], shownVersionId: null } });
    render(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={page} />);
    const keep = screen.getByRole("button", { name: /use my drawing/i });
    await act(async () => {
      fireEvent.click(keep);
    });
    expect(keepOriginalDrawingAction).toHaveBeenCalledWith({ pageId: "page-1" });
    expect(screen.queryByRole("button", { name: /use my drawing/i })).toBeNull();
  });

  it("links the pages around it and the plan", () => {
    render(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={{ ...page, aiPicture: undefined }} />);
    expect(screen.getByRole("link", { name: "Back a page" }).getAttribute("href")).toBe("/books/book-a/pages/1");
    expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toBe("/books/book-a/pages/3");
    expect(screen.getByRole("link", { name: "My plan" }).getAttribute("href")).toBe("/books/book-a/plan");
  });
});
