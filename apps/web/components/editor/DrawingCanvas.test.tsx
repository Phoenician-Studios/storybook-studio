// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadTestSpeller } from "@/lib/editor/test-speller";
import { PageEditor } from "./PageEditor";

const speller = loadTestSpeller();

beforeAll(() => {
  const rect = { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) };
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  document.elementFromPoint = () => null;
});

afterEach(cleanup);

function drawStroke(canvas: HTMLElement, from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "touch", button: 0, clientX: from[0], clientY: from[1] });
  fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: "touch", clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "touch", clientX: to[0], clientY: to[1] });
}

const marks = () => screen.getByTestId("drawing-canvas").getAttribute("aria-label") ?? "";

describe("drawing canvas", () => {
  it("records a stroke from a finger, and undoes and redoes it", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const canvas = await screen.findByTestId("drawing-canvas");
    const undoButton = screen.getByRole("button", { name: "Undo drawing" });
    const redoButton = screen.getByRole("button", { name: "Redo drawing" });
    expect(undoButton).toHaveProperty("disabled", true);

    drawStroke(canvas, [10, 10], [80, 60]);
    drawStroke(canvas, [20, 30], [40, 90]);
    expect(marks()).toContain("2 marks");

    fireEvent.click(undoButton);
    expect(marks()).toContain("1 mark ");
    fireEvent.click(redoButton);
    expect(marks()).toContain("2 marks");
  });

  it("ignores a second finger while a stroke is being drawn", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const canvas = await screen.findByTestId("drawing-canvas");
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "touch", button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: "touch", button: 0, clientX: 200, clientY: 200 });
    fireEvent.pointerMove(canvas, { pointerId: 2, pointerType: "touch", clientX: 220, clientY: 220 });
    fireEvent.pointerUp(canvas, { pointerId: 2, pointerType: "touch", clientX: 220, clientY: 220 });
    expect(marks()).toContain("0 marks");
    fireEvent.pointerMove(canvas, { pointerId: 1, pointerType: "touch", clientX: 40, clientY: 40 });
    fireEvent.pointerUp(canvas, { pointerId: 1, pointerType: "touch", clientX: 40, clientY: 40 });
    expect(marks()).toContain("1 mark ");
  });

  it("focuses the canvas when a stroke starts, so Ctrl+Z reaches the drawing", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const canvas = await screen.findByTestId("drawing-canvas");
    drawStroke(canvas, [10, 10], [80, 60]);
    expect(document.activeElement).toBe(canvas);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "z", ctrlKey: true });
    expect(marks()).toContain("0 marks");
  });

  it("undoes with Ctrl+Z and redoes with Ctrl+Shift+Z", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const canvas = await screen.findByTestId("drawing-canvas");
    drawStroke(canvas, [10, 10], [80, 60]);
    fireEvent.keyDown(canvas, { key: "z", ctrlKey: true });
    expect(marks()).toContain("0 marks");
    fireEvent.keyDown(canvas, { key: "Z", ctrlKey: true, shiftKey: true });
    expect(marks()).toContain("1 mark ");
  });

  it("lets the child pick each tool and color from the keyboard-reachable rail", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    await screen.findByTestId("drawing-canvas");
    for (const name of ["Crayon", "Marker", "Paint", "Eraser"]) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(screen.getByRole("button", { name }).getAttribute("aria-pressed")).toBe("true");
    }
    fireEvent.click(screen.getByRole("radio", { name: "Blue" }));
    expect(screen.getByRole("radio", { name: "Blue" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Green" }).getAttribute("aria-checked")).toBe("false");
  });

  it("hides the drawing tools on the words-only layout and keeps the drawing", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    drawStroke(await screen.findByTestId("drawing-canvas"), [10, 10], [80, 60]);
    fireEvent.click(screen.getByRole("button", { name: "Words only" }));
    expect(screen.queryByRole("navigation", { name: "Drawing tools" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Full picture" }));
    expect(marks()).toContain("1 mark ");
  });
});
