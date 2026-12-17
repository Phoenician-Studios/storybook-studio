"use client";

import type { Box } from "@storybook-studio/book-layout";
import { useEffect, useRef, useState } from "react";
import { brushWidths, pressureFrom } from "@/lib/drawing/brushes";
import { itemCount } from "@/lib/drawing/edit";
import { renderItem, renderLayer, renderStroke } from "@/lib/drawing/render";
import { halfExtents, isBrushTool, isPlaced, type BrushTool, type Drawing, type Layer, type PlacedItem, type Point, type Stroke, type Tool } from "@/lib/drawing/types";

/**
 * The drawing surface over the layout's picture box. Finger, mouse and
 * stylus all use Pointer Events; a pen's pressure changes the line width.
 * One canvas per layer (so the eraser only cuts its own layer), plus one on
 * top for the stroke being drawn and the selected shape or sticker.
 */
export function DrawingCanvas({
  box,
  pxPerIn,
  drawing,
  activeLayerId,
  tool,
  color,
  selectedId,
  disabled = false,
  onStroke,
  onPlace,
  onFill,
  onSelect,
  onMove,
  onCutout,
}: {
  /** The layout's picture box, in inches from the page's bleed edge. */
  box: Box;
  pxPerIn: number;
  drawing: Drawing;
  activeLayerId: string;
  tool: Tool;
  color: string;
  selectedId: string | null;
  /** True while the active layer is hidden: nothing can be drawn or placed on it. */
  disabled?: boolean;
  onStroke: (stroke: Stroke) => void;
  /** A tap with the shapes or stickers tool on an empty spot: place one there. */
  onPlace: (at: { x: number; y: number }) => void;
  /** A tap with the fill tool: fill the area there. */
  onFill: (at: { x: number; y: number }) => void;
  onSelect: (itemId: string | null) => void;
  /** A shape or sticker dragged to a new spot. */
  onMove: (itemId: string, to: { x: number; y: number }) => void;
  /** With the "cut out" tool (SS-75): the box dragged over the picture, in page inches. */
  onCutout?: (area: Box) => void;
}) {
  const live = useRef<HTMLCanvasElement>(null);
  const points = useRef<Point[] | null>(null);
  const strokeId = useRef("");
  const drag = useRef<{ item: PlacedItem; dx: number; dy: number; x: number; y: number } | null>(null);
  // One stroke or drag at a time: other fingers are ignored until the first one lifts.
  const activePointer = useRef<number | null>(null);
  // The box being dragged with the "cut out" tool (SS-75), corner to corner.
  const cut = useRef<{ from: { x: number; y: number }; to: { x: number; y: number } } | null>(null);
  // Previews drawn inside the active layer, so they sit at its depth: the eraser
  // (it cuts into its layer), strokes under other artwork, and dragged items.
  const [preview, setPreview] = useState<{ stroke?: Stroke; moved?: PlacedItem } | null>(null);
  const width = box.width * pxPerIn;
  const height = box.height * pxPerIn;
  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  const scale = pxPerIn * dpr;
  const brush: BrushTool | null = isBrushTool(tool) ? tool : null;
  const isBrush = brush !== null;
  const activeLayer = drawing.layers.find((l) => l.id === activeLayerId);
  const artworkAbove = hasArtworkAbove(drawing, activeLayerId);
  const selected = activeLayer?.items.find((i): i is PlacedItem => i.id === selectedId && isPlaced(i));

  // The selection outline sits on the live canvas.
  useEffect(() => {
    paintLive(live.current, box, scale, selected ?? null, null);
  }, [selected, box, scale]);

  const pagePoint = (clientX: number, clientY: number, target: HTMLElement) => {
    const rect = target.getBoundingClientRect();
    return { x: box.x + (clientX - rect.left) / pxPerIn, y: box.y + (clientY - rect.top) / pxPerIn };
  };

  const current = (): Stroke | null =>
    points.current && brush
      ? { kind: "stroke", id: strokeId.current, tool: brush, color, width: brushWidths[brush], points: points.current }
      : null;

  const drawLive = () => {
    const stroke = current();
    if (!stroke) return;
    if (stroke.tool === "eraser" || artworkAbove) {
      setPreview({ stroke: { ...stroke, points: [...stroke.points] } });
      return;
    }
    paintLive(live.current, box, scale, null, stroke);
  };

  const end = (e: React.PointerEvent<HTMLCanvasElement>, cancelled: boolean) => {
    if (e.pointerId !== activePointer.current) return;
    activePointer.current = null;
    if (cut.current) {
      const area = cutoutBox(cut.current.from, cut.current.to, box);
      cut.current = null;
      paintLive(live.current, box, scale, null, null);
      if (!cancelled && area) onCutout?.(area);
      return;
    }
    if (drag.current) {
      const { item, x, y } = drag.current;
      drag.current = null;
      setPreview(null);
      if (!cancelled && (x !== item.x || y !== item.y)) onMove(item.id, { x, y });
      else paintLive(live.current, box, scale, item, null);
      return;
    }
    const stroke = current();
    points.current = null;
    setPreview(null);
    paintLive(live.current, box, scale, selected ?? null, null);
    if (stroke && !cancelled) onStroke(stroke);
  };

  const canvasProps = {
    width: Math.round(width * dpr),
    height: Math.round(height * dpr),
    style: { width, height },
  };

  return (
    <div className="absolute" style={{ left: box.x * pxPerIn, top: box.y * pxPerIn, width, height }}>
      {drawing.layers.map((layer) => (
        <LayerCanvas
          key={layer.id}
          layer={layer.id === activeLayerId && preview ? withPreview(layer, preview) : layer}
          box={box}
          scale={scale}
          {...canvasProps}
        />
      ))}
      <canvas
        ref={live}
        {...canvasProps}
        role="img"
        aria-label={`Drawing area: draw with your finger, a pen or the mouse. ${countLabel(itemCount(drawing))} so far.`}
        data-testid="drawing-canvas"
        className={`absolute left-0 top-0 touch-none outline-none ${isBrush || tool === "cutout" ? "cursor-crosshair" : "cursor-pointer"}`}
        tabIndex={-1}
        onPointerDown={(e) => {
          if (e.button !== 0 && e.pointerType === "mouse") return;
          if (disabled || activePointer.current !== null) return;
          activePointer.current = e.pointerId;
          // Focus the canvas so Ctrl/Cmd+Z and arrow keys reach the drawing, not the page.
          e.currentTarget.focus({ preventScroll: true });
          try {
            // Keep the stroke going if the finger slides off the canvas.
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Some pointers can't be captured; drawing still works without it.
          }
          const at = pagePoint(e.clientX, e.clientY, e.currentTarget);
          if (tool === "cutout") {
            onSelect(null);
            cut.current = { from: at, to: at };
            return;
          }
          if (tool === "fill") {
            activePointer.current = null;
            onSelect(null);
            onFill(at);
            return;
          }
          if (!isBrush) {
            const hit = activeLayer ? topPlacedAt(activeLayer, at) : undefined;
            if (hit) {
              onSelect(hit.id);
              drag.current = { item: hit, dx: at.x - hit.x, dy: at.y - hit.y, x: hit.x, y: hit.y };
            } else {
              activePointer.current = null;
              onPlace(at);
            }
            return;
          }
          onSelect(null);
          strokeId.current = crypto.randomUUID();
          points.current = [{ ...at, pressure: pressureFrom(e) }];
          drawLive();
        }}
        onPointerMove={(e) => {
          if (e.pointerId !== activePointer.current) return;
          if (cut.current) {
            cut.current = { ...cut.current, to: pagePoint(e.clientX, e.clientY, e.currentTarget) };
            paintLive(live.current, box, scale, null, null, cutoutBox(cut.current.from, cut.current.to, box));
            return;
          }
          if (drag.current) {
            const at = pagePoint(e.clientX, e.clientY, e.currentTarget);
            drag.current = { ...drag.current, x: at.x - drag.current.dx, y: at.y - drag.current.dy };
            const moved = { ...drag.current.item, x: drag.current.x, y: drag.current.y };
            // Move the item itself (in its layer), and its outline with it.
            setPreview({ moved });
            paintLive(live.current, box, scale, moved, null);
            return;
          }
          if (!points.current) return;
          const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
          for (const ev of events.length > 0 ? events : [e.nativeEvent]) {
            points.current.push({ ...pagePoint(ev.clientX, ev.clientY, e.currentTarget), pressure: pressureFrom(ev) });
          }
          drawLive();
        }}
        onPointerUp={(e) => end(e, false)}
        onPointerCancel={(e) => end(e, true)}
      />
    </div>
  );
}

function LayerCanvas({
  layer,
  box,
  scale,
  ...canvasProps
}: {
  layer: Layer;
  box: Box;
  scale: number;
  width: number;
  height: number;
  style: { width: number; height: number };
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ref.current || !ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ref.current.width, ref.current.height);
    renderLayer(ctx, layer, { pxPerIn: scale, origin: { x: box.x, y: box.y } });
  }, [layer, box, scale]);
  return <canvas ref={ref} {...canvasProps} aria-hidden="true" className="absolute left-0 top-0" />;
}

/** Whether any visible layer above this one has artwork. If so, a stroke must preview inside its own layer. */
export function hasArtworkAbove(drawing: Drawing, layerId: string): boolean {
  const index = drawing.layers.findIndex((l) => l.id === layerId);
  return drawing.layers.slice(index + 1).some((l) => l.visible && l.items.length > 0);
}

/** A layer with the live preview applied: a moved item in its new spot, or the stroke being drawn on top. */
export function withPreview(layer: Layer, preview: { stroke?: Stroke; moved?: PlacedItem }): Layer {
  const { stroke, moved } = preview;
  const items = moved ? layer.items.map((i) => (i.id === moved.id ? moved : i)) : layer.items;
  return { ...layer, items: stroke ? [...items, stroke] : items };
}

/** The topmost shape or sticker under a point, on one layer. */
export function topPlacedAt(layer: Layer, at: { x: number; y: number }): PlacedItem | undefined {
  for (let i = layer.items.length - 1; i >= 0; i--) {
    const item = layer.items[i];
    if (!item || !isPlaced(item)) continue;
    const half = halfExtents(item);
    if (Math.abs(at.x - item.x) <= half.x && Math.abs(at.y - item.y) <= half.y) return item;
  }
  return undefined;
}

/** Live layer: the stroke being drawn, a dragged item, and the selection outline. */
function paintLive(
  canvas: HTMLCanvasElement | null,
  box: Box,
  scale: number,
  outline: PlacedItem | null,
  draw: Stroke | PlacedItem | null,
  area: Box | null = null,
) {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, -box.x * scale, -box.y * scale);
  if (draw?.kind === "stroke") renderStroke(ctx, draw, scale);
  else if (draw) renderItem(ctx, draw, scale);
  if (outline) {
    ctx.save();
    ctx.strokeStyle = "#0B6E6A";
    ctx.lineWidth = 3 / scale;
    ctx.setLineDash([8 / scale, 6 / scale]);
    const half = halfExtents(outline);
    ctx.strokeRect(outline.x - half.x - 0.05, outline.y - half.y - 0.05, half.x * 2 + 0.1, half.y * 2 + 0.1);
    ctx.restore();
  }
  if (area) {
    // The part being cut out (SS-75): a dashed box over a light veil.
    ctx.save();
    ctx.fillStyle = "rgba(11, 110, 106, 0.12)";
    ctx.fillRect(area.x, area.y, area.width, area.height);
    ctx.strokeStyle = "#0B6E6A";
    ctx.lineWidth = 3 / scale;
    ctx.setLineDash([8 / scale, 6 / scale]);
    ctx.strokeRect(area.x, area.y, area.width, area.height);
    ctx.restore();
  }
}

/** Smallest part that can be cut out, in inches: anything smaller was a tap, not a drag. */
export const MIN_CUTOUT_IN = 0.3;

/** The box between two corners, kept inside the picture; null when it's too small to cut out. */
export function cutoutBox(from: { x: number; y: number }, to: { x: number; y: number }, picture: Box): Box | null {
  const x0 = Math.max(picture.x, Math.min(from.x, to.x));
  const y0 = Math.max(picture.y, Math.min(from.y, to.y));
  const x1 = Math.min(picture.x + picture.width, Math.max(from.x, to.x));
  const y1 = Math.min(picture.y + picture.height, Math.max(from.y, to.y));
  if (x1 - x0 < MIN_CUTOUT_IN || y1 - y0 < MIN_CUTOUT_IN) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function countLabel(n: number): string {
  return `${n} ${n === 1 ? "mark" : "marks"}`;
}
