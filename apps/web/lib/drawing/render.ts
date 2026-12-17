import type { Box } from "@storybook-studio/book-layout";
import { seededRandom, widthAt } from "./brushes";
import { maskRects } from "./fill";
import { drawSticker, traceShape } from "./shapes";
import type { Item, Layer, Point, Stroke } from "./types";

/** The parts of CanvasRenderingContext2D the renderer uses. */
export type DrawingContext = Pick<
  CanvasRenderingContext2D,
  | "save"
  | "restore"
  | "beginPath"
  | "closePath"
  | "moveTo"
  | "lineTo"
  | "bezierCurveTo"
  | "arc"
  | "rect"
  | "clip"
  | "stroke"
  | "fill"
  | "clearRect"
  | "setTransform"
  | "translate"
  | "scale"
  | "lineWidth"
  | "lineCap"
  | "lineJoin"
  | "strokeStyle"
  | "fillStyle"
  | "globalAlpha"
  | "globalCompositeOperation"
  | "shadowBlur"
  | "shadowColor"
  | "drawImage"
>;

/** How a canvas maps to the page. */
export interface View {
  /** Canvas pixels per inch, device pixel ratio included. */
  readonly pxPerIn: number;
  /** The page point (in inches) drawn at the canvas's top-left corner. */
  readonly origin: { readonly x: number; readonly y: number };
  /** Limits drawing to a box, in page inches. */
  readonly clip?: Box;
}

/**
 * Draws one layer. Each layer gets its own canvas (on screen) or buffer (in
 * the print export), so the eraser only cuts into its own layer. The screen
 * and the export both use this, so the printed picture matches.
 */
export function renderLayer(ctx: DrawingContext, layer: Layer, view: View): void {
  if (!layer.visible) return;
  ctx.save();
  ctx.setTransform(view.pxPerIn, 0, 0, view.pxPerIn, -view.origin.x * view.pxPerIn, -view.origin.y * view.pxPerIn);
  if (view.clip) {
    ctx.beginPath();
    ctx.rect(view.clip.x, view.clip.y, view.clip.width, view.clip.height);
    ctx.clip();
  }
  for (const item of layer.items) renderItem(ctx, item, view.pxPerIn);
  ctx.restore();
}

/** Draws one item, in page inches (the caller sets the transform). */
export function renderItem(ctx: DrawingContext, item: Item, pxPerIn: number): void {
  switch (item.kind) {
    case "stroke":
      renderStroke(ctx, item, pxPerIn);
      break;
    case "fill": {
      // One path of row spans, filled once: no seams between rows.
      ctx.save();
      ctx.fillStyle = item.color;
      ctx.beginPath();
      for (const r of maskRects(item.mask)) ctx.rect(r.x, r.y, r.width, r.height);
      ctx.fill();
      ctx.restore();
      break;
    }
    case "shape":
      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.scale(item.size, item.size);
      ctx.fillStyle = item.color;
      traceShape(ctx, item.shape);
      ctx.fill();
      ctx.restore();
      break;
    case "sticker":
      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.scale(item.size, item.size);
      drawSticker(ctx, item.sticker);
      ctx.restore();
      break;
    case "character": {
      // The character's own pixels, scaled to its size and mirrored when flipped (SS-75).
      const height = item.size * item.aspect;
      ctx.save();
      ctx.translate(item.x, item.y);
      if (item.flipped) ctx.scale(-1, 1);
      ctx.drawImage(item.image, -item.size / 2, -height / 2, item.size, height);
      ctx.restore();
      break;
    }
  }
}

/** Soft edge of watercolor paint, in inches, so it looks the same on screen and in print. */
export const PAINT_SOFT_EDGE_IN = 0.06;

/**
 * Draws one stroke, in page inches (the caller sets the transform).
 * `pxPerIn` is the canvas pixels per inch, device pixel ratio included: canvas
 * blur is measured in pixels and ignores the transform, so it's scaled here.
 */
export function renderStroke(ctx: DrawingContext, stroke: Stroke, pxPerIn: number): void {
  if (stroke.points.length === 0) return;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  switch (stroke.tool) {
    case "marker":
      // Fully opaque: the stroke is drawn segment by segment, and any see-through
      // would darken every joint into a dot.
      ctx.strokeStyle = stroke.color;
      ctx.fillStyle = stroke.color;
      drawVariableWidth(ctx, stroke);
      break;
    case "eraser":
      ctx.globalCompositeOperation = "destination-out";
      ctx.strokeStyle = "#000";
      ctx.fillStyle = "#000";
      drawVariableWidth(ctx, stroke);
      break;
    case "paint":
      // Watercolor: wide, see-through, soft-edged. One path, so the stroke doesn't darken where it overlaps itself.
      ctx.globalAlpha = 0.38;
      ctx.strokeStyle = stroke.color;
      ctx.shadowColor = stroke.color;
      ctx.shadowBlur = PAINT_SOFT_EDGE_IN * pxPerIn;
      ctx.lineWidth = averageWidth(stroke) * 1.3;
      tracePath(ctx, stroke.points, 0, 0);
      ctx.stroke();
      break;
    case "crayon": {
      // Crayon: a few thin, slightly offset passes, so paper shows through like wax.
      const random = seededRandom(stroke.id);
      const width = averageWidth(stroke);
      ctx.strokeStyle = stroke.color;
      ctx.globalAlpha = 0.45;
      for (let pass = 0; pass < 4; pass++) {
        ctx.lineWidth = width * (0.35 + random() * 0.25);
        tracePath(ctx, stroke.points, (random() - 0.5) * width * 0.6, (random() - 0.5) * width * 0.6);
        ctx.stroke();
      }
      break;
    }
  }
  ctx.restore();
}

function tracePath(ctx: DrawingContext, points: readonly Point[], dx: number, dy: number): void {
  const [first, ...rest] = points;
  if (!first) return;
  ctx.beginPath();
  ctx.moveTo(first.x + dx, first.y + dy);
  // A single tap still leaves a dot.
  if (rest.length === 0) ctx.lineTo(first.x + dx + 0.0001, first.y + dy);
  for (const p of rest) ctx.lineTo(p.x + dx, p.y + dy);
}

/** Opaque tools follow pressure along the stroke: one segment at a time. */
function drawVariableWidth(ctx: DrawingContext, stroke: Stroke): void {
  const { points, width } = stroke;
  const [first] = points;
  if (!first) return;
  if (points.length === 1) {
    ctx.beginPath();
    ctx.arc(first.x, first.y, widthAt(width, first) / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    ctx.lineWidth = (widthAt(width, a) + widthAt(width, b)) / 2;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
}

function averageWidth(stroke: Stroke): number {
  const total = stroke.points.reduce((sum, p) => sum + widthAt(stroke.width, p), 0);
  return stroke.points.length ? total / stroke.points.length : stroke.width;
}
