"use client";

import type { Box } from "@storybook-studio/book-layout";
import { useEffect, useRef } from "react";
import { brushWidths, pressureFrom } from "@/lib/drawing/brushes";
import { renderDrawing, renderStroke } from "@/lib/drawing/render";
import type { BrushTool, Drawing, Point, Stroke } from "@/lib/drawing/types";

/**
 * The drawing surface over the layout's picture box. Finger, mouse and
 * stylus all use Pointer Events; a pen's pressure changes the line width.
 * Two canvases: the drawing so far, and the stroke being drawn on top.
 */
export function DrawingCanvas({
  box,
  pxPerIn,
  drawing,
  tool,
  color,
  onStroke,
}: {
  /** The layout's picture box, in inches from the page's bleed edge. */
  box: Box;
  pxPerIn: number;
  drawing: Drawing;
  tool: BrushTool;
  color: string;
  onStroke: (stroke: Stroke) => void;
}) {
  const base = useRef<HTMLCanvasElement>(null);
  const live = useRef<HTMLCanvasElement>(null);
  const points = useRef<Point[] | null>(null);
  const strokeId = useRef("");
  // One stroke at a time: other fingers are ignored until the first one lifts.
  const activePointer = useRef<number | null>(null);
  const width = box.width * pxPerIn;
  const height = box.height * pxPerIn;

  // Redraw the committed drawing whenever it changes (new stroke, undo, redo).
  useEffect(() => {
    paint(base.current, drawing, box, pxPerIn);
  }, [drawing, box, pxPerIn]);

  const pointAt = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: box.x + (e.clientX - rect.left) / pxPerIn,
      y: box.y + (e.clientY - rect.top) / pxPerIn,
      pressure: pressureFrom(e),
    };
  };

  const current = (): Stroke | null =>
    points.current
      ? { id: strokeId.current, tool, color, width: brushWidths[tool], points: points.current }
      : null;

  const drawLive = () => {
    const stroke = current();
    if (!stroke) return;
    if (tool === "eraser") {
      // The eraser has to cut into the drawing itself, so redraw it with the eraser stroke.
      paint(base.current, { strokes: [...drawing.strokes, stroke] }, box, pxPerIn);
      return;
    }
    const prepared = prepare(live.current, box, pxPerIn);
    if (prepared) renderStroke(prepared.ctx, stroke, prepared.scale);
  };

  const finish = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerId !== activePointer.current) return;
    activePointer.current = null;
    const stroke = current();
    points.current = null;
    clear(live.current);
    if (stroke) onStroke(stroke);
  };

  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  const canvasProps = {
    width: Math.round(width * dpr),
    height: Math.round(height * dpr),
    style: { width, height },
    className: "absolute left-0 top-0",
  };

  return (
    <div className="absolute" style={{ left: box.x * pxPerIn, top: box.y * pxPerIn, width, height }}>
      <canvas ref={base} {...canvasProps} aria-hidden="true" />
      <canvas
        ref={live}
        {...canvasProps}
        role="img"
        aria-label={`Drawing area: draw with your finger, a pen or the mouse. ${drawing.strokes.length} ${drawing.strokes.length === 1 ? "mark" : "marks"} so far.`}
        data-testid="drawing-canvas"
        className={`${canvasProps.className} cursor-crosshair touch-none outline-none`}
        tabIndex={-1}
        onPointerDown={(e) => {
          if (e.button !== 0 && e.pointerType === "mouse") return;
          if (activePointer.current !== null) return;
          activePointer.current = e.pointerId;
          // Focus the canvas so Ctrl/Cmd+Z reaches the drawing's undo, not the page.
          e.currentTarget.focus({ preventScroll: true });
          try {
            // Keep the stroke going if the finger slides off the canvas.
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Some pointers can't be captured; drawing still works without it.
          }
          strokeId.current = crypto.randomUUID();
          points.current = [pointAt(e)];
          drawLive();
        }}
        onPointerMove={(e) => {
          if (!points.current || e.pointerId !== activePointer.current) return;
          const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
          if (events.length > 0) {
            const rect = e.currentTarget.getBoundingClientRect();
            for (const ev of events) {
              points.current.push({
                x: box.x + (ev.clientX - rect.left) / pxPerIn,
                y: box.y + (ev.clientY - rect.top) / pxPerIn,
                pressure: pressureFrom(ev),
              });
            }
          } else {
            points.current.push(pointAt(e));
          }
          drawLive();
        }}
        onPointerUp={finish}
        onPointerCancel={finish}
      />
    </div>
  );
}

function prepare(canvas: HTMLCanvasElement | null, box: Box, pxPerIn: number) {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return null;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  return withView(ctx, canvas, box, pxPerIn);
}

/** Sets the page-inch transform. `scale` is canvas pixels per inch, device pixel ratio included. */
function withView(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement, box: Box, pxPerIn: number) {
  const scale = (canvas.width / (box.width * pxPerIn)) * pxPerIn;
  ctx.setTransform(scale, 0, 0, scale, -box.x * scale, -box.y * scale);
  return { ctx, scale };
}

function paint(canvas: HTMLCanvasElement | null, drawing: Drawing, box: Box, pxPerIn: number) {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const scale = (canvas.width / (box.width * pxPerIn)) * pxPerIn;
  renderDrawing(ctx, drawing, { pxPerIn: scale, origin: { x: box.x, y: box.y } });
}

function clear(canvas: HTMLCanvasElement | null) {
  const ctx = canvas?.getContext("2d");
  if (!canvas || !ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}
