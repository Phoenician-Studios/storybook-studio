// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlipbookPageView } from "./flipbookTypes";

// SS-94: picture URLs are signed and short-lived, so the flipbook page asks
// the server for fresh ones before they expire and when a picture fails to
// load. Synthetic data.

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const { RefreshingFlipbook, REFRESH_MARGIN_MS } = await import("./RefreshingFlipbook");

const pages: FlipbookPageView[] = [
  { number: 1, kind: "story", pageId: "page-1", layout: "full_bleed", part: "whole", text: "", imageUrl: "/media/synthetic", aiLabel: null },
  { number: 2, kind: "blank" },
];

beforeEach(() => {
  refresh.mockReset();
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("RefreshingFlipbook", () => {
  it("refreshes the page shortly before the picture URLs expire", () => {
    render(<RefreshingFlipbook trim="hardcover_8_5x8_5" pages={pages} preflight={false} picturesExpireInMs={5 * 60_000} />);
    act(() => {
      vi.advanceTimersByTime(5 * 60_000 - REFRESH_MARGIN_MS - 1);
    });
    expect(refresh).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("doesn't refresh a book without pictures", () => {
    render(<RefreshingFlipbook trim="hardcover_8_5x8_5" pages={pages} preflight={false} picturesExpireInMs={null} />);
    act(() => {
      vi.advanceTimersByTime(60 * 60_000);
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes once when a picture fails to load, not on every failure", () => {
    render(<RefreshingFlipbook trim="hardcover_8_5x8_5" pages={pages} preflight={false} picturesExpireInMs={null} />);
    const img = screen.getByRole("img");
    fireEvent.error(img);
    fireEvent.error(img);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
