import { pageGeometry } from "@storybook-studio/book-layout";
import { describe, expect, it } from "vitest";
import { brushWidths, DEFAULT_PRESSURE, pressureFrom, seededRandom, widthAt } from "./brushes";
import { addItem, addLayer, canAddLayer, findItem, itemCount, removeItem, setLayerVisible, updatePlaced } from "./edit";
import { renderForPrint } from "./export";
import { canRedo, canUndo, commit, redo, startHistory, undo } from "./history";
import { renderLayer, type DrawingContext, type View } from "./render";
import { emptyDrawing, MAX_LAYERS, shapeKinds, stickerKinds, type Drawing, type Item, type Stroke } from "./types";

const stroke = (id: string, tool: Stroke["tool"] = "marker"): Stroke => ({
  kind: "stroke",
  id,
  tool,
  color: "#3E8A33",
  width: brushWidths[tool],
  points: [
    { x: 1, y: 1, pressure: 0.5 },
    { x: 2, y: 1.5, pressure: 0.5 },
  ],
});
const oneLayer = (items: Item[], visible = true): Drawing => ({ layers: [{ id: "l1", name: "Layer 1", visible, items }] });
const withStrokes = (...ids: string[]): Drawing => oneLayer(ids.map((id) => stroke(id)));
const strokesOf = (d: Drawing) => d.layers.flatMap((l) => l.items).map((i) => i.id);
/** Draws a whole drawing on one context, layer by layer (tests only). */
const renderDrawing = (ctx: DrawingContext, d: Drawing, view: View) => d.layers.forEach((l) => renderLayer(ctx, l, view));

describe("undo and redo", () => {
  it("undoes and redoes in order, with no limit", () => {
    let h = startHistory(emptyDrawing);
    const steps = Array.from({ length: 500 }, (_, i) => `s${i}`);
    for (let i = 1; i <= steps.length; i++) h = commit(h, withStrokes(...steps.slice(0, i)));
    expect(itemCount(h.present)).toBe(500);

    for (let i = 0; i < 500; i++) h = undo(h);
    expect(itemCount(h.present)).toBe(0);
    expect(canUndo(h)).toBe(false);

    h = redo(redo(h));
    expect(strokesOf(h.present)).toEqual(["s0", "s1"]);
  });

  it("clears redo after a new stroke", () => {
    let h = commit(commit(startHistory(emptyDrawing), withStrokes("a")), withStrokes("a", "b"));
    h = undo(h);
    expect(canRedo(h)).toBe(true);
    h = commit(h, withStrokes("a", "c"));
    expect(canRedo(h)).toBe(false);
    expect(strokesOf(h.present)).toEqual(["a", "c"]);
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
    closePath: record("closePath"),
    bezierCurveTo: record("bezierCurveTo"),
    translate: record("translate"),
    scale: record("scale"),
    drawImage: record("drawImage"),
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
      renderDrawing(first.ctx, oneLayer([stroke("x", tool)]), { pxPerIn: 100, origin: { x: 0, y: 0 } });
      renderDrawing(second.ctx, oneLayer([stroke("x", tool)]), { pxPerIn: 100, origin: { x: 0, y: 0 } });
      expect(first.calls.some((c) => c.startsWith("stroke") || c.startsWith("fill"))).toBe(true);
      expect(first.calls).toEqual(second.calls);
    }
  });

  it("scales the paint's soft edge with resolution, so print matches the screen", () => {
    const blurAt = (pxPerIn: number) => {
      const { ctx } = recorder();
      const blurs: number[] = [];
      Object.defineProperty(ctx, "shadowBlur", { set: (v: number) => blurs.push(v), get: () => 0 });
      renderDrawing(ctx, oneLayer([stroke("p", "paint")]), { pxPerIn, origin: { x: 0, y: 0 } });
      return Math.max(...blurs);
    };
    expect(blurAt(300) / blurAt(75)).toBeCloseTo(4);
  });

  it("draws a single tap as a dot", () => {
    const { ctx, calls } = recorder();
    renderDrawing(ctx, oneLayer([{ ...stroke("dot"), points: [{ x: 1, y: 1, pressure: 0.5 }] }]), { pxPerIn: 1, origin: { x: 0, y: 0 } });
    expect(calls).toContain("fill()");
  });

  it("scales page inches to pixels and shifts by the view origin", () => {
    const { ctx, calls } = recorder();
    renderDrawing(ctx, emptyDrawing, { pxPerIn: 300, origin: { x: 0.125, y: 0.25 } });
    expect(calls).toContain("setTransform(300,0,0,300,-37.5,-75)");
  });
});

describe("print export", () => {
  /** A fake canvas factory: every canvas records into its own list. */
  function canvases() {
    const made: { size: [number, number]; calls: string[] }[] = [];
    const create = (w: number, h: number) => {
      const { ctx, calls } = recorder();
      made.push({ size: [w, h], calls });
      return { getContext: () => ctx as DrawingContext & { drawImage(): void } };
    };
    return { made, create };
  }

  it("renders trim plus bleed at 300 DPI, clipped to the picture box", () => {
    const { made, create } = canvases();
    const { width, height } = renderForPrint(create, withStrokes("a"), "hardcover_8_5x8_5", "picture_top");
    expect([width, height]).toEqual([2625, 2625]);
    expect(made.map((m) => m.size)).toEqual([[2625, 2625], [2625, 2625]]);
    const layerCalls = made[1]?.calls ?? [];
    expect(layerCalls).toContain("setTransform(300,0,0,300,0,0)");
    const picture = pageGeometry("hardcover_8_5x8_5", "picture_top").picture;
    if (!picture) throw new Error("picture_top has a picture box");
    expect(layerCalls).toContain(`rect(${picture.x},${picture.y},${picture.width},${+picture.height.toFixed(4)})`);
    expect(made[0]?.calls.filter((c) => c.startsWith("drawImage"))).toHaveLength(1);
  });

  it("draws each visible layer on its own buffer, so the eraser only cuts its own layer", () => {
    const { made, create } = canvases();
    const drawing: Drawing = {
      layers: [
        { id: "a", name: "Layer 1", visible: true, items: [stroke("under")] },
        { id: "b", name: "Layer 2", visible: true, items: [stroke("on-top"), stroke("rub", "eraser")] },
        { id: "c", name: "Layer 3", visible: false, items: [stroke("hidden")] },
      ],
    };
    renderForPrint(create, drawing, "hardcover_8_5x8_5", "full_bleed");
    // The page plus one buffer per visible layer: the hidden layer isn't printed.
    expect(made).toHaveLength(3);
    expect(made[0]?.calls.filter((c) => c.startsWith("drawImage"))).toHaveLength(2);
    // Each marker or eraser stroke here is one segment: one stroke() call. The eraser
    // lands on layer 2's buffer only, so layer 1's drawing is untouched by it.
    const strokesDrawn = (i: number) => made[i]?.calls.filter((c) => c === "stroke()").length;
    expect(strokesDrawn(1)).toBe(1);
    expect(strokesDrawn(2)).toBe(2);
  });

  it("draws nothing for a words-only page, even if strokes were kept", () => {
    const { made, create } = canvases();
    const { width } = renderForPrint(create, withStrokes("a", "b"), "hardcover_8_5x8_5", "text_only");
    expect(width).toBe(2625);
    expect(made).toHaveLength(1);
    expect(made[0]?.calls.filter((c) => c.startsWith("stroke") || c.startsWith("fill"))).toEqual([]);
  });

  it("exports a two-page spread at its full width", () => {
    const { create } = canvases();
    const { width, height } = renderForPrint(create, emptyDrawing, "softcover_8x8", "spread");
    expect([width, height]).toEqual([4875, 2475]);
  });
});

describe("shapes and stickers", () => {
  it("draws every shape and sticker, placed by its center and scaled by its size", () => {
    for (const shape of shapeKinds) {
      const { ctx, calls } = recorder();
      renderDrawing(ctx, oneLayer([{ kind: "shape", id: shape, shape, color: "#E8613C", x: 2, y: 3, size: 1.5 }]), { pxPerIn: 100, origin: { x: 0, y: 0 } });
      expect(calls).toContain("translate(2,3)");
      expect(calls).toContain("scale(1.5,1.5)");
      expect(calls).toContain("fill()");
    }
    for (const sticker of stickerKinds) {
      const { ctx, calls } = recorder();
      renderDrawing(ctx, oneLayer([{ kind: "sticker", id: sticker, sticker, x: 1, y: 1, size: 2 }]), { pxPerIn: 100, origin: { x: 0, y: 0 } });
      expect(calls.some((c) => c === "fill()" || c === "stroke()")).toBe(true);
    }
  });
});

describe("edits", () => {
  const sun = { kind: "sticker", id: "sun-1", sticker: "sun", x: 2, y: 2, size: 1.5 } as const;

  it("adds, moves, resizes and removes a placed item without touching the old drawing", () => {
    const before = addItem(emptyDrawing, "layer-1", sun);
    const moved = updatePlaced(before, "sun-1", { x: 3, size: 2 });
    expect(findItem(before, "sun-1")).toMatchObject({ x: 2, size: 1.5 });
    expect(findItem(moved, "sun-1")).toMatchObject({ x: 3, y: 2, size: 2 });
    expect(findItem(removeItem(moved, "sun-1"), "sun-1")).toBeUndefined();
  });

  it("never moves strokes with the placed-item edit", () => {
    const d = addItem(emptyDrawing, "layer-1", stroke("s"));
    expect(updatePlaced(d, "s", { x: 9 })).toEqual(d);
  });

  it("adds layers on top up to the limit, and hides them", () => {
    let d = emptyDrawing;
    for (let i = 2; i <= MAX_LAYERS + 2; i++) d = addLayer(d, `l${i}`);
    expect(d.layers).toHaveLength(MAX_LAYERS);
    expect(canAddLayer(d)).toBe(false);
    expect(d.layers.map((l) => l.name)).toEqual(["Layer 1", "Layer 2", "Layer 3", "Layer 4"]);
    expect(setLayerVisible(d, "l2", false).layers[1]?.visible).toBe(false);
  });

  it("ignores an edit to a layer that doesn't exist", () => {
    expect(addItem(emptyDrawing, "nope", sun)).toBe(emptyDrawing);
  });
});
