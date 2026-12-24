// @vitest-environment jsdom
import { originalArtPageLayout, printSpecs } from "@storybook-studio/book-layout";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FlipbookPage } from "./FlipbookPage";

// SS-131: the "Original art" spread in the flipbook, placed with print's
// boxes (`originalArtPageLayout`): the heading on the left page, each kept
// original fitted whole into its cell with its page as the caption, and no AI
// label. Synthetic data only.

const trim = "hardcover_8_5x8_5" as const;
const pxPerIn = 40;

afterEach(cleanup);

describe("an Original art page", () => {
  it("shows the heading on the left page, each first drawing fitted whole and captioned with its page, without an AI label", () => {
    const drawings = [
      { page: 2, imageUrl: "/media/original-2" },
      { page: 5, imageUrl: "/media/original-5" },
    ];
    render(<FlipbookPage trim={trim} page={{ number: 26, kind: "original_art", side: "left", drawings }} side="left" pxPerIn={pxPerIn} preflight={false} />);
    expect(screen.getByRole("heading", { name: "Original art" })).toBeTruthy();
    expect(screen.getByText("The pictures as they were first drawn.")).toBeTruthy();
    const first = screen.getByAltText("The first drawing for page 2");
    expect(first.getAttribute("src")).toBe("/media/original-2");
    expect(first.className).toContain("object-contain");
    expect(screen.getByText("Page 5")).toBeTruthy();
    expect(screen.queryByTestId("ai-helper-label")).toBeNull();

    // Each drawing sits in print's cell for it (the view is the trim box outside preflight mode).
    const spec = printSpecs[trim];
    const cell = originalArtPageLayout(spec, "left", 2).cells[0]?.picture;
    if (!cell) throw new Error("expected a cell");
    const box = (first.parentElement as HTMLElement).style;
    expect(parseFloat(box.left)).toBeCloseTo((cell.x - spec.bleedIn) * pxPerIn);
    expect(parseFloat(box.width)).toBeCloseTo(cell.width * pxPerIn);
  });

  it("has no heading on the right page, and leaves a drawing whose link isn't ready empty but captioned", () => {
    render(<FlipbookPage trim={trim} page={{ number: 27, kind: "original_art", side: "right", drawings: [{ page: 7, imageUrl: null }] }} side="right" pxPerIn={pxPerIn} preflight={false} />);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("Page 7")).toBeTruthy();
  });

  it("asks for fresh links when a drawing fails to load", () => {
    const onPictureError = vi.fn();
    render(
      <FlipbookPage
        trim={trim}
        page={{ number: 27, kind: "original_art", side: "right", drawings: [{ page: 3, imageUrl: "/media/expired" }] }}
        side="right"
        pxPerIn={pxPerIn}
        preflight={false}
        onPictureError={onPictureError}
      />,
    );
    fireEvent.error(screen.getByAltText("The first drawing for page 3"));
    expect(onPictureError).toHaveBeenCalledOnce();
  });
});

describe("the copyright page", () => {
  it("shows our logo at its foot, as print does, and no other keepsake page does (SS-223)", () => {
    const shown = (keepsake: "copyright" | "about_the_author") =>
      render(<FlipbookPage trim={trim} page={{ number: 24, kind: "keepsake", keepsake, content: null }} side="right" pxPerIn={pxPerIn} preflight={false} />);
    shown("copyright");
    expect(screen.getByTestId("copyright-logo").getAttribute("src")).toBe("/brand/logo.svg");
    cleanup();
    shown("about_the_author");
    expect(screen.queryByTestId("copyright-logo")).toBeNull();
  });
});
