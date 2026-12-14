// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadTestSpeller } from "@/lib/editor/test-speller";
import { hasArtworkAbove, withPreview } from "./DrawingCanvas";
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
    for (const name of ["Fill", "Shapes", "Stickers"]) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(screen.getByRole("button", { name }).getAttribute("aria-pressed")).toBe("true");
    }
    cleanup();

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

/** Undo until the drawing is empty; returns how many undos that took. */
function undosToEmpty(): number {
  const undo = screen.getByRole("button", { name: "Undo drawing" });
  let n = 0;
  while (!(undo as HTMLButtonElement).disabled && n < 50) {
    fireEvent.click(undo);
    n++;
  }
  return n;
}

describe("shapes and stickers (no freehand needed)", () => {
  it("adds a shape from the keyboard-reachable panel, then moves, resizes and removes it", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    await screen.findByTestId("drawing-canvas");
    fireEvent.click(screen.getByRole("button", { name: "Shapes" }));
    fireEvent.click(screen.getByRole("button", { name: "Add star" }));
    expect(marks()).toContain("1 mark ");

    const controls = screen.getByRole("group", { name: "Change the selected one" });
    fireEvent.click(within(controls).getByRole("button", { name: "Move right" }));
    fireEvent.click(within(controls).getByRole("button", { name: "Bigger" }));
    fireEvent.click(within(controls).getByRole("button", { name: "Remove" }));
    expect(marks()).toContain("0 marks");
    expect(screen.queryByRole("group", { name: "Change the selected one" })).toBeNull();
    // Add, move, bigger and remove are each one undo step.
    expect(undosToEmpty()).toBe(4);
  });

  it("places a sticker where the child taps, and drags it to a new spot", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const canvas = await screen.findByTestId("drawing-canvas");
    fireEvent.click(screen.getByRole("button", { name: "Stickers" }));
    fireEvent.pointerDown(canvas, { pointerId: 1, pointerType: "touch", button: 0, clientX: 200, clientY: 150 });
    expect(marks()).toContain("1 mark ");

    // Drag it from where it landed.
    fireEvent.pointerDown(canvas, { pointerId: 2, pointerType: "touch", button: 0, clientX: 200, clientY: 150 });
    fireEvent.pointerMove(canvas, { pointerId: 2, pointerType: "touch", clientX: 320, clientY: 180 });
    fireEvent.pointerUp(canvas, { pointerId: 2, pointerType: "touch", clientX: 320, clientY: 180 });
    expect(marks()).toContain("1 mark ");
    expect(undosToEmpty()).toBe(2);
  });

  it("moves the selected sticker with the arrow keys", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const canvas = await screen.findByTestId("drawing-canvas");
    fireEvent.click(screen.getByRole("button", { name: "Stickers" }));
    fireEvent.click(screen.getByRole("button", { name: "Add moon" }));
    fireEvent.keyDown(canvas, { key: "ArrowLeft" });
    fireEvent.keyDown(canvas, { key: "ArrowUp" });
    expect(undosToEmpty()).toBe(3);
  });
});

describe("layers", () => {
  it("are hidden in Junior mode", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    await screen.findByTestId("drawing-canvas");
    expect(screen.queryByRole("heading", { name: "Layers" })).toBeNull();
  });

  it("let an Explorer add layers up to four, pick one to draw on, and hide one", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" mode="explorer" speller={speller} />);
    const canvas = await screen.findByTestId("drawing-canvas");
    expect(screen.getByRole("heading", { name: "Layers" })).toBeTruthy();
    const add = screen.getByRole("button", { name: "Add a layer" });
    for (let i = 0; i < 5; i++) fireEvent.click(add);
    expect(add).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Layer 4 (drawing here)" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Layer 1" }));
    expect(screen.getByRole("button", { name: "Layer 1 (drawing here)" })).toBeTruthy();
    drawStroke(canvas, [10, 10], [80, 60]);
    expect(marks()).toContain("1 mark ");

    fireEvent.click(screen.getByRole("button", { name: "Hide Layer 1" }));
    expect(screen.getByRole("button", { name: "Show Layer 1" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("keyboard access to earlier artwork", () => {
  it("lists the placed shapes and stickers so any of them can be picked again", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    await screen.findByTestId("drawing-canvas");
    fireEvent.click(screen.getByRole("button", { name: "Stickers" }));
    fireEvent.click(screen.getByRole("button", { name: "Add sun" }));
    fireEvent.click(screen.getByRole("button", { name: "Add sun" }));
    fireEvent.click(screen.getByRole("button", { name: "Add tree" }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("group", { name: "Change the selected one" })).toBeNull();

    const onPicture = screen.getByRole("group", { name: "On your picture" });
    const names = within(onPicture).getAllByRole("button").map((b) => b.textContent);
    expect(names).toEqual(["Sun", "Sun 2", "Tree"]);
    fireEvent.click(within(onPicture).getByRole("button", { name: "Sun" }));
    expect(within(onPicture).getByRole("button", { name: "Sun" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(within(screen.getByRole("group", { name: "On your picture" })).getAllByRole("button").map((b) => b.textContent)).toEqual(["Sun", "Tree"]);
  });
});

describe("hidden layers", () => {
  it("can't be drawn or placed on, and say so", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" mode="explorer" speller={speller} />);
    const canvas = await screen.findByTestId("drawing-canvas");
    fireEvent.click(screen.getByRole("button", { name: "Hide Layer 1" }));
    expect(screen.getByRole("status").textContent).toBe("Layer 1 is hidden. Show it to draw on it.");
    drawStroke(canvas, [10, 10], [80, 60]);
    fireEvent.click(screen.getByRole("button", { name: "Stickers" }));
    fireEvent.click(screen.getByRole("button", { name: "Add sun" }));
    expect(marks()).toContain("0 marks");

    fireEvent.click(screen.getByRole("button", { name: "Show Layer 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Add sun" }));
    expect(marks()).toContain("1 mark ");
  });
});

describe("live previews sit at the active layer's depth", () => {
  const sun = { kind: "sticker", id: "sun", sticker: "sun", x: 1, y: 1, size: 1 } as const;
  const tree = { kind: "sticker", id: "tree", sticker: "tree", x: 3, y: 1, size: 1 } as const;
  const stroke = { kind: "stroke", id: "s", tool: "marker", color: "#000", width: 0.1, points: [] } as const;
  const layer = { id: "a", name: "Layer 1", visible: true, items: [sun, tree] };

  it("moves the dragged item itself instead of drawing a second copy", () => {
    const moved = { ...sun, x: 4 };
    expect(withPreview(layer, { moved }).items).toEqual([moved, tree]);
  });

  it("draws the stroke in progress on top of its own layer", () => {
    expect(withPreview(layer, { stroke }).items).toEqual([sun, tree, stroke]);
  });

  it("knows when a layer has visible artwork above it", () => {
    const drawing = {
      layers: [layer, { id: "b", name: "Layer 2", visible: true, items: [] }, { id: "c", name: "Layer 3", visible: false, items: [sun] }],
    };
    expect(hasArtworkAbove(drawing, "a")).toBe(false);
    expect(hasArtworkAbove({ layers: [layer, { ...drawing.layers[2]!, visible: true }] }, "a")).toBe(true);
    expect(hasArtworkAbove({ layers: [layer] }, "a")).toBe(false);
  });
});
