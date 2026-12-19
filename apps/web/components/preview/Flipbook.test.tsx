// @vitest-environment jsdom
import { pageGeometry } from "@storybook-studio/book-layout";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Flipbook, TURN_MS } from "./Flipbook";
import type { FlipbookPageView } from "./flipbookTypes";

// SS-94: the flipbook shows the printed pages in print order, one opening at
// a time, turns with the keyboard and the buttons, skips the animation for
// reduced motion, and shows print guides only in preflight mode. Synthetic data.

const label = { text: "AI helper", kidText: "A computer helped with this." };

function book(): FlipbookPageView[] {
  const pages: FlipbookPageView[] = [
    { number: 1, kind: "story", pageId: "page-1", layout: "picture_top", part: "whole", text: "Synthetic page one.", imageUrl: "/media/one", aiLabel: null },
    { number: 2, kind: "story", pageId: "page-2", layout: "spread", part: "left", text: "", imageUrl: "/media/spread", aiLabel: label },
    { number: 3, kind: "story", pageId: "page-2", layout: "spread", part: "right", text: "", imageUrl: "/media/spread", aiLabel: label },
    { number: 4, kind: "story", pageId: "page-3", layout: "text_only", part: "whole", text: "Synthetic page four.", imageUrl: null, aiLabel: null },
  ];
  for (let n = 5; n <= 22; n++) pages.push({ number: n, kind: "blank" });
  pages.push({ number: 23, kind: "keepsake", keepsake: "about_the_author", content: { kind: "about_the_author", heading: "About the Author", lines: ["Synthetic Kid made this book at age 5 to 8."] } });
  pages.push({ number: 24, kind: "keepsake", keepsake: "copyright", content: null });
  return pages;
}

function mockMotion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({ matches: reduce && query.includes("reduce"), addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );
}

const shownPages = () => screen.queryAllByTestId("flipbook-page").map((el) => Number(el.getAttribute("data-page-number")));

beforeEach(() => mockMotion(true));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Flipbook", () => {
  it("opens on page 1 alone, then turns to pairs of pages with the buttons", () => {
    render(<Flipbook trim="hardcover_8_5x8_5" pages={book()} />);
    expect(shownPages()).toEqual([1]);
    expect(screen.getByRole("status").textContent).toBe("Page 1 of 24");
    expect((screen.getByRole("button", { name: "Previous pages" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Next pages" }));
    expect(shownPages()).toEqual([2, 3]);
    expect(screen.getByRole("status").textContent).toBe("Pages 2–3 of 24");
    fireEvent.click(screen.getByRole("button", { name: "Previous pages" }));
    expect(shownPages()).toEqual([1]);
  });

  it("turns with the arrow keys, Home and End, and ends on the last page alone", () => {
    render(<Flipbook trim="hardcover_8_5x8_5" pages={book()} />);
    const region = screen.getByRole("region");
    fireEvent.keyDown(region, { key: "ArrowRight" });
    fireEvent.keyDown(region, { key: "ArrowRight" });
    expect(shownPages()).toEqual([4, 5]);
    fireEvent.keyDown(region, { key: "ArrowLeft" });
    expect(shownPages()).toEqual([2, 3]);
    fireEvent.keyDown(region, { key: "End" });
    expect(shownPages()).toEqual([24]);
    expect((screen.getByRole("button", { name: "Next pages" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("This page fills in when a grown-up approves the book.")).toBeTruthy();
    fireEvent.keyDown(region, { key: "Home" });
    expect(shownPages()).toEqual([1]);
  });

  it("shows the page's words and picture, and labels an AI picture on each half of a spread, as print does", () => {
    render(<Flipbook trim="hardcover_8_5x8_5" pages={book()} />);
    expect(screen.getByText("Synthetic page one.")).toBeTruthy();
    expect(screen.getByRole("img", { name: "The picture on page 1" }).getAttribute("src")).toBe("/media/one");
    fireEvent.click(screen.getByRole("button", { name: "Next pages" }));
    const labels = screen.getAllByTestId("ai-helper-label");
    expect(labels).toHaveLength(2);
    // Sized as print sizes it (0.14 in type), so it covers as much of the picture as it will in the book.
    expect(parseFloat(labels[0]?.style.fontSize ?? "")).toBeCloseTo(0.14 * (290 / 8.5));
    expect(labels[0]?.textContent).toContain("AI helper");
    expect(screen.getByRole("img", { name: "Picture on page 2, made with an AI helper" })).toBeTruthy();
  });

  it("places the child's drawing at the bleed corner, the page's height tall, clipped by the picture box (as print)", () => {
    const pxPerIn = 290 / 8.5;
    render(<Flipbook trim="hardcover_8_5x8_5" pages={book()} />);
    const img = screen.getByRole("img", { name: "The picture on page 1" });
    const g = pageGeometry("hardcover_8_5x8_5", "picture_top");
    expect(img.className).not.toContain("object-cover");
    expect(parseFloat(img.style.left)).toBeCloseTo(-(g.picture?.x ?? NaN) * pxPerIn);
    expect(parseFloat(img.style.top)).toBeCloseTo(-(g.picture?.y ?? NaN) * pxPerIn);
    expect(parseFloat(img.style.height)).toBeCloseTo(g.bleedBox.height * pxPerIn);
    expect(img.style.width).toBe("auto");
    expect(img.parentElement?.className).toContain("overflow-hidden");
  });

  it("fills the layout's picture box with an AI version, offset so each half of a spread shows its own half", () => {
    const pxPerIn = 290 / 8.5;
    render(<Flipbook trim="hardcover_8_5x8_5" pages={book()} />);
    fireEvent.click(screen.getByRole("button", { name: "Next pages" }));
    const [left, right] = screen.getAllByRole("img") as HTMLImageElement[];
    const bleed = pageGeometry("hardcover_8_5x8_5", "spread").bleedBox;
    expect(parseFloat(left?.parentElement?.style.width ?? "")).toBeCloseTo(bleed.width * pxPerIn);
    expect(left?.className).toContain("object-cover");
    // Each half shows the export from its own trim edge: the right half starts one page width further in.
    const box = (img: HTMLImageElement | undefined) => img?.parentElement?.style;
    expect(parseFloat(box(left)?.left ?? "")).toBeCloseTo(-0.125 * pxPerIn);
    expect(parseFloat(box(right)?.left ?? "")).toBeCloseTo(-(0.125 + 8.5) * pxPerIn);
  });

  it("hides the trim and bleed guides unless in preflight mode", () => {
    const { unmount } = render(<Flipbook trim="hardcover_8_5x8_5" pages={book()} />);
    expect(screen.queryByTestId("print-guides")).toBeNull();
    unmount();
    render(<Flipbook trim="softcover_8x8" pages={book()} preflight />);
    const page = screen.getByTestId("flipbook-page");
    expect(within(page).getByTestId("trim-guide")).toBeTruthy();
    expect(within(page).getByTestId("safe-guide")).toBeTruthy();
    // Page 1 is a right-hand page: the bleed shows on its outside edges only.
    const pxPerIn = 290 / 8;
    expect(parseFloat(page.style.width)).toBeCloseTo((8 + 0.125) * pxPerIn);
    expect(parseFloat(page.style.height)).toBeCloseTo((8 + 0.25) * pxPerIn);
  });

  it("turns the page with a 3D animation when motion is allowed, then shows the next opening", () => {
    mockMotion(false);
    vi.useFakeTimers();
    render(<Flipbook trim="hardcover_8_5x8_5" pages={book()} />);
    fireEvent.click(screen.getByRole("button", { name: "Next pages" }));
    const leaf = screen.getByTestId("turning-page");
    expect(leaf.style.animation).toContain("flipbook-turn-next");
    // A second press during the turn is ignored.
    fireEvent.click(screen.getByRole("button", { name: "Next pages" }));
    act(() => {
      vi.advanceTimersByTime(TURN_MS);
    });
    expect(screen.queryByTestId("turning-page")).toBeNull();
    expect(shownPages()).toEqual([2, 3]);
  });

  it("doesn't animate when the device asks for reduced motion", () => {
    render(<Flipbook trim="hardcover_8_5x8_5" pages={book()} />);
    fireEvent.click(screen.getByRole("button", { name: "Next pages" }));
    expect(screen.queryByTestId("turning-page")).toBeNull();
    expect(shownPages()).toEqual([2, 3]);
  });

  it("scales the book down to fit a narrow screen", () => {
    let report: ((entries: { contentRect: { width: number } }[]) => void) | null = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: (entries: { contentRect: { width: number } }[]) => void) {
          report = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    render(<Flipbook trim="hardcover_8_5x8_5" pages={book()} />);
    expect(parseFloat(screen.getByTestId("flipbook-page").style.width)).toBeCloseTo(290);
    act(() => report?.([{ contentRect: { width: 340 } }]));
    expect(parseFloat(screen.getByTestId("flipbook-page").style.width)).toBeCloseTo(170);
  });

  it("gives Previous and Next touch targets of at least 48 px", () => {
    render(<Flipbook trim="hardcover_8_5x8_5" pages={book()} />);
    for (const name of ["Previous pages", "Next pages"]) {
      const button = screen.getByRole("button", { name });
      expect(button.className).toContain("h-[52px]");
      expect(button.className).toContain("w-[52px]");
    }
  });

  describe("one page at a time on a narrow screen (SS-102)", () => {
    /** A ResizeObserver that reports `width` once, as the browser does when it starts observing. */
    function mockWidth(width: number) {
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(private readonly callback: (entries: { contentRect: { width: number } }[]) => void) {}
          observe() {
            this.callback([{ contentRect: { width } }]);
          }
          disconnect() {}
        },
      );
    }

    it("shows each page alone, big enough to read, and turns one page at a time with the buttons and the keys", () => {
      mockWidth(360);
      const onShown = vi.fn();
      render(<Flipbook trim="hardcover_8_5x8_5" pages={book()} pageWidthPx={440} singlePageBelowPx={560} onShownPagesChange={onShown} />);
      expect(shownPages()).toEqual([1]);
      // The one page uses the whole width, not half of it.
      expect(screen.getByTestId("flipbook-page").style.width).toBe("360px");
      fireEvent.click(screen.getByRole("button", { name: "Next page" }));
      expect(shownPages()).toEqual([2]);
      expect(screen.getByRole("status").textContent).toBe("Page 2 of 24");
      fireEvent.keyDown(screen.getByRole("region"), { key: "ArrowRight" });
      expect(shownPages()).toEqual([3]);
      fireEvent.keyDown(screen.getByRole("region"), { key: "End" });
      expect(shownPages()).toEqual([24]);
      expect((screen.getByRole("button", { name: "Next page" }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.keyDown(screen.getByRole("region"), { key: "Home" });
      expect(shownPages()).toEqual([1]);
      expect(onShown.mock.calls.map(([numbers]) => numbers)).toEqual([[1], [2], [3], [24], [1]]);
    });

    it("never plays the 3D turn in one-page mode, even when motion is allowed", () => {
      mockMotion(false);
      mockWidth(360);
      render(<Flipbook trim="hardcover_8_5x8_5" pages={book()} singlePageBelowPx={560} />);
      fireEvent.click(screen.getByRole("button", { name: "Next page" }));
      expect(screen.queryByTestId("turning-page")).toBeNull();
      expect(shownPages()).toEqual([2]);
    });

    it("shows two pages side by side when there is room, and tells the viewer which pages are open", () => {
      mockWidth(900);
      const onShown = vi.fn();
      render(<Flipbook trim="hardcover_8_5x8_5" pages={book()} singlePageBelowPx={560} onShownPagesChange={onShown} />);
      fireEvent.click(screen.getByRole("button", { name: "Next pages" }));
      expect(shownPages()).toEqual([2, 3]);
      expect(onShown).toHaveBeenLastCalledWith([2, 3]);
    });

    it("keeps the preflight view two pages wide", () => {
      mockWidth(360);
      render(<Flipbook trim="hardcover_8_5x8_5" pages={book()} preflight singlePageBelowPx={560} />);
      expect(screen.getByRole("button", { name: "Next pages" })).toBeTruthy();
    });
  });
});
