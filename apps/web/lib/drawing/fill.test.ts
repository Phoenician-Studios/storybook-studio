import { describe, expect, it } from "vitest";
import { decodeRuns, encodeRuns, FILL_PX_PER_IN, floodFill, isEmptyMask, maskRects } from "./fill";
import { fillAt } from "./fill-raster";
import { renderLayer, type DrawingContext } from "./render";
import type { Layer } from "./types";

/** A width × height RGBA buffer with an opaque square outline from (a,a) to (b,b). */
function ring(width: number, height: number, a: number, b: number): Uint8ClampedArray {
  const px = new Uint8ClampedArray(width * height * 4);
  const ink = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    px[i] = 30;
    px[i + 1] = 39;
    px[i + 2] = 64;
    px[i + 3] = 255;
  };
  for (let t = a; t <= b; t++) {
    ink(t, a);
    ink(t, b);
    ink(a, t);
    ink(b, t);
  }
  return px;
}

const count = (mask: Uint8Array) => mask.reduce((n, v) => n + v, 0);

describe("flood fill", () => {
  it("fills inside a closed outline, tucked one pixel under it, and nothing outside", () => {
    const mask = floodFill(ring(20, 20, 5, 14), 20, 20, 9, 9);
    // Inside is 8 × 8; grown one pixel left, right, up and down it covers the
    // outline's inner edge (10 × 10) except the four corners: 96.
    expect(count(mask)).toBe(96);
    expect(mask[9 * 20 + 9]).toBe(1);
    expect(mask[0]).toBe(0);
    expect(mask[2 * 20 + 2]).toBe(0);
  });

  it("fills the outside when tapped outside", () => {
    const mask = floodFill(ring(20, 20, 5, 14), 20, 20, 1, 1);
    expect(mask[0]).toBe(1);
    expect(mask[9 * 20 + 9]).toBe(0);
  });

  it("recolors a line when tapped on it", () => {
    const mask = floodFill(ring(20, 20, 5, 14), 20, 20, 5, 5);
    expect(mask[5 * 20 + 14]).toBe(1);
    expect(mask[9 * 20 + 9]).toBe(0);
  });

  it("ignores a tap outside the raster", () => {
    expect(count(floodFill(ring(4, 4, 0, 3), 4, 4, 9, 9))).toBe(0);
  });

  it("handles a large empty area without running out of stack", () => {
    const size = 600;
    expect(count(floodFill(new Uint8ClampedArray(size * size * 4), size, size, 300, 300))).toBe(size * size);
  });
});

describe("masks", () => {
  it("round-trip through run-length encoding", () => {
    const mask = floodFill(ring(20, 20, 5, 14), 20, 20, 9, 9);
    expect(decodeRuns(encodeRuns(mask), mask.length)).toEqual(mask);
    expect(encodeRuns(new Uint8Array([1, 1, 0]))).toEqual([0, 2, 1]);
  });

  it("turn into row spans in page inches that cover exactly the filled pixels", () => {
    const box = { x: 1, y: 2, width: 0.2, height: 0.2 };
    const mask = { box, width: 20, height: 20, runs: encodeRuns(floodFill(ring(20, 20, 5, 14), 20, 20, 9, 9)) };
    const rects = maskRects(mask);
    const area = rects.reduce((sum, r) => sum + r.width * r.height, 0);
    expect(area).toBeCloseTo(96 * 0.01 * 0.01);
    for (const r of rects) {
      expect(r.x).toBeGreaterThanOrEqual(1);
      expect(r.x + r.width).toBeLessThanOrEqual(1.2 + 1e-9);
    }
    expect(isEmptyMask(mask)).toBe(false);
    expect(isEmptyMask({ ...mask, runs: [400] })).toBe(true);
  });

  it("split a span that wraps past the end of a row", () => {
    const rects = maskRects({ box: { x: 0, y: 0, width: 4, height: 2 }, width: 4, height: 2, runs: [2, 4, 2] });
    expect(rects).toEqual([
      { x: 2, y: 0, width: 2, height: 1 },
      { x: 0, y: 1, width: 2, height: 1 },
    ]);
  });
});

describe("filling a layer", () => {
  it("rasterizes the active layer, fills around the tap and keeps the mask in page inches", () => {
    const box = { x: 0.125, y: 0.125, width: 0.2, height: 0.2 };
    const pixels = ring(20, 20, 5, 14);
    const drawn: number[] = [];
    const ctx = {
      save() {},
      restore() {},
      setTransform(a: number) {
        drawn.push(a);
      },
      beginPath() {},
      rect() {},
      clip() {},
      getImageData: () => ({ data: pixels }),
    } as unknown as DrawingContext & Pick<CanvasRenderingContext2D, "getImageData">;
    const fill = fillAt(
      { id: "l", name: "Layer 1", visible: false, items: [] },
      box,
      { x: box.x + 0.095, y: box.y + 0.095 },
      "#F4B23E",
      "fill-1",
      (w, h) => (w === 20 && h === 20 ? ctx : null),
    );
    // Rendered at the fill resolution, even though the layer is hidden on screen.
    expect(drawn).toContain(FILL_PX_PER_IN);
    expect(fill).toMatchObject({ kind: "fill", id: "fill-1", color: "#F4B23E", mask: { box, width: 20, height: 20 } });
    expect(fill && count(decodeRuns(fill.mask.runs, 400))).toBe(96);
  });

  it("leaves earlier fills out of the outline, so refilling never creeps through a line", () => {
    const box = { x: 0, y: 0, width: 0.2, height: 0.2 };
    const pixels = ring(20, 20, 5, 14);
    const drawnRects: number[] = [];
    const ctx = {
      save() {},
      restore() {},
      setTransform() {},
      beginPath() {},
      rect() {
        drawnRects.push(1);
      },
      fill() {},
      clip() {},
      getImageData: () => ({ data: pixels }),
    } as unknown as DrawingContext & Pick<CanvasRenderingContext2D, "getImageData">;
    const tap = { x: 0.095, y: 0.095 };
    const first = fillAt({ id: "l", name: "L", visible: true, items: [] }, box, tap, "#F4B23E", "f1", () => ctx);
    if (!first) throw new Error("expected a fill");
    let layer: Layer = { id: "l", name: "L", visible: true, items: [first] };
    // Ten more fills in the same spot, each on top of the last: the area never grows.
    for (let i = 0; i < 10; i++) {
      const next = fillAt(layer, box, tap, i % 2 ? "#3E8A33" : "#F4B23E", `f${i}`, () => ctx);
      if (!next) throw new Error("expected a fill");
      expect(next.mask.runs).toEqual(first.mask.runs);
      layer = { ...layer, items: [next] };
    }
    // The earlier fills were never drawn into the raster used to find the area.
    expect(drawnRects).toEqual([]);
  });

  it("does nothing for a tap outside the picture or without a canvas", () => {
    const layer = { id: "l", name: "Layer 1", visible: true, items: [] };
    const box = { x: 0, y: 0, width: 1, height: 1 };
    expect(fillAt(layer, box, { x: 5, y: 5 }, "#000", "f", () => null)).toBeNull();
    expect(fillAt(layer, box, { x: 0.5, y: 0.5 }, "#000", "f", () => null)).toBeNull();
  });

  it("draws a fill as one path of spans, filled once", () => {
    const calls: string[] = [];
    const rec = (name: string) => () => calls.push(name);
    const ctx = {
      save: rec("save"),
      restore: rec("restore"),
      setTransform: rec("setTransform"),
      beginPath: rec("beginPath"),
      rect: rec("rect"),
      fill: rec("fill"),
      clip: rec("clip"),
    } as unknown as DrawingContext;
    const mask = { box: { x: 0, y: 0, width: 4, height: 2 }, width: 4, height: 2, runs: [2, 4, 2] };
    renderLayer(ctx, { id: "l", name: "L", visible: true, items: [{ kind: "fill", id: "f", color: "#000", mask }] }, { pxPerIn: 1, origin: { x: 0, y: 0 } });
    expect(calls.filter((c) => c === "rect")).toHaveLength(2);
    expect(calls.filter((c) => c === "fill")).toHaveLength(1);
  });
});
