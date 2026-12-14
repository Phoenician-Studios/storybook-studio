import { pageGeometry } from "@storybook-studio/book-layout";
import { describe, expect, it } from "vitest";
import { brushWidths, DEFAULT_PRESSURE, pressureFrom, seededRandom, widthAt } from "./brushes";
import { renderForPrint } from "./export";
import { canRedo, canUndo, commit, redo, startHistory, undo } from "./history";
import { renderDrawing, type DrawingContext } from "./render";
import { emptyDrawing, type Drawing, type Stroke } from "./types";

const stroke = (id: string, tool: Stroke["tool"] = "marker"): Stroke => ({
  id,
  tool,
  color: "#3E8A33",
  width: brushWidths[tool],
  points: [
    { x: 1, y: 1, pressure: 0.5 },
    { x: 2, y: 1.5, pressure: 0.5 },
  ],
});
const withStrokes = (...ids: string[]): Drawing => ({ strokes: ids.map((id) => stroke(id)) });

describe("undo and redo", () => {
  it("undoes and redoes in order, with no limit", () => {
    let h = startHistory(emptyDrawing);
    const steps = Array.from({ length: 500 }, (_, i) => `s${i}`);
    for (let i = 1; i <= steps.length; i++) h = commit(h, withStrokes(...steps.slice(0, i)));
    expect(h.present.strokes).toHaveLength(500);

    for (let i = 0; i < 500; i++) h = undo(h);
    expect(h.present.strokes).toHaveLength(0);
    expect(canUndo(h)).toBe(false);

    h = redo(redo(h));
    expect(h.present.strokes.map((s) => s.id)).toEqual(["s0", "s1"]);
  });

  it("clears redo after a new stroke", () => {
    let h = commit(commit(startHistory(emptyDrawing), withStrokes("a")), withStrokes("a", "b"));
    h = undo(h);
    expect(canRedo(h)).toBe(true);
    h = commit(h, withStrokes("a", "c"));
    expect(canRedo(h)).toBe(false);
    expect(h.present.strokes.map((s) => s.id)).toEqual(["a", "c"]);
  });

  it("does nothing when there's nothing to undo or redo", () => {
    const h = startHistory(emptyDrawing);
    expect(undo(h)).toBe(h);
    expect(redo(h)).toBe(h);
  });
});

describe("pressure", () => {
  it("uses a pen's pressure and a default for mouse and finger", () => {
    expect(pressureFrom({ pointerType: "pen", pressure: 0.9 })).toBe(0.9);
    expect(pressureFrom({ pointerType: "pen", pressure: 0 })).toBe(0.05);
    expect(pressureFrom({ pointerType: "mouse", pressure: 0.5 })).toBe(DEFAULT_PRESSURE);
    expect(pressureFrom({ pointerType: "touch", pressure: 1 })).toBe(DEFAULT_PRESSURE);
  });

  it("makes lines thicker when pressing harder", () => {
    expect(widthAt(0.1, { x: 0, y: 0, pressure: 1 })).toBeGreaterThan(widthAt(0.1, { x: 0, y: 0, pressure: 0.2 }));
  });
});

describe("textures", () => {
  it("are the same every time a stroke is drawn", () => {
    const a = seededRandom("stroke-1");
    const b = seededRandom("stroke-1");
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect(seededRandom("stroke-2")()).not.toBe(seededRandom("stroke-1")());
  });
});

/** A fake 2D context that records what was drawn. */
function recorder() {
  const calls: string[] = [];
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push(`${name}(${args.map((a) => (typeof a === "number" ? +a.toFixed(4) : String(a))).join(",")})`);
    };
  const ctx = {
    save: record("save"),
    restore: record("restore"),
    beginPath: record("beginPath"),
    moveTo: record("moveTo"),
    lineTo: record("lineTo"),
    arc: record("arc"),
    rect: record("rect"),
    clip: record("clip"),
    stroke: record("stroke"),
    fill: record("fill"),
    clearRect: record("clearRect"),
    setTransform: record("setTransform"),
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    strokeStyle: "",
    fillStyle: "",
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    shadowBlur: 0,
    shadowColor: "",
  } as unknown as DrawingContext;
  return { ctx, calls };
}

describe("rendering", () => {
  it("draws every tool, and draws a crayon stroke the same way twice", () => {
    for (const tool of ["crayon", "marker", "paint", "eraser"] as const) {
      const first = recorder();
      const second = recorder();
      renderDrawing(first.ctx, { strokes: [stroke("x", tool)] }, { pxPerIn: 100, origin: { x: 0, y: 0 } });
      renderDrawing(second.ctx, { strokes: [stroke("x", tool)] }, { pxPerIn: 100, origin: { x: 0, y: 0 } });
      expect(first.calls.some((c) => c.startsWith("stroke") || c.startsWith("fill"))).toBe(true);
      expect(first.calls).toEqual(second.calls);
    }
  });

  it("scales the paint's soft edge with resolution, so print matches the screen", () => {
    const blurAt = (pxPerIn: number) => {
      const { ctx } = recorder();
      const blurs: number[] = [];
      Object.defineProperty(ctx, "shadowBlur", { set: (v: number) => blurs.push(v), get: () => 0 });
      renderDrawing(ctx, { strokes: [stroke("p", "paint")] }, { pxPerIn, origin: { x: 0, y: 0 } });
      return Math.max(...blurs);
    };
    expect(blurAt(300) / blurAt(75)).toBeCloseTo(4);
  });

  it("draws a single tap as a dot", () => {
    const { ctx, calls } = recorder();
    renderDrawing(ctx, { strokes: [{ ...stroke("dot"), points: [{ x: 1, y: 1, pressure: 0.5 }] }] }, { pxPerIn: 1, origin: { x: 0, y: 0 } });
    expect(calls).toContain("fill()");
  });

  it("scales page inches to pixels and shifts by the view origin", () => {
    const { ctx, calls } = recorder();
    renderDrawing(ctx, emptyDrawing, { pxPerIn: 300, origin: { x: 0.125, y: 0.25 } });
    expect(calls).toContain("setTransform(300,0,0,300,-37.5,-75)");
  });
});

describe("print export", () => {
  it("renders trim plus bleed at 300 DPI, clipped to the picture box", () => {
    const sizes: [number, number][] = [];
    const { calls, ctx } = recorder();
    const { width, height } = renderForPrint(
      (w, h) => {
        sizes.push([w, h]);
        return { getContext: () => ctx };
      },
      withStrokes("a"),
      "hardcover_8_5x8_5",
      "picture_top",
    );
    expect([width, height]).toEqual([2625, 2625]);
    expect(sizes).toEqual([[2625, 2625]]);
    expect(calls).toContain("setTransform(300,0,0,300,0,0)");
    const picture = pageGeometry("hardcover_8_5x8_5", "picture_top").picture;
    if (!picture) throw new Error("picture_top has a picture box");
    expect(calls).toContain(`rect(${picture.x},${picture.y},${picture.width},${+picture.height.toFixed(4)})`);
  });

  it("draws nothing for a words-only page, even if strokes were kept", () => {
    const { ctx, calls } = recorder();
    const { width } = renderForPrint(() => ({ getContext: () => ctx }), withStrokes("a", "b"), "hardcover_8_5x8_5", "text_only");
    expect(width).toBe(2625);
    expect(calls.filter((c) => c.startsWith("stroke") || c.startsWith("fill"))).toEqual([]);
  });

  it("exports a two-page spread at its full width", () => {
    const { ctx } = recorder();
    const { width, height } = renderForPrint(() => ({ getContext: () => ctx }), emptyDrawing, "softcover_8x8", "spread");
    expect([width, height]).toEqual([4875, 2475]);
  });
});
