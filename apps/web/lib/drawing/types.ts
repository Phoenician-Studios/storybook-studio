import type { FillMask } from "./fill";

/** Freehand tools in the tool rail (Editor mockup). */
export const brushTools = ["crayon", "marker", "paint", "eraser"] as const;
export type BrushTool = (typeof brushTools)[number];

export function isBrushTool(tool: string): tool is BrushTool {
  return (brushTools as readonly string[]).includes(tool);
}

/** Every tool: brushes, plus placing shapes and stickers (no freehand needed). */
export type Tool = BrushTool | "fill" | "shapes" | "stickers";

/** A point on the page, in inches from the page's bleed edge (as in book-layout). */
export interface Point {
  readonly x: number;
  readonly y: number;
  /** 0–1. Pens report it; mouse and most fingers don't, so they get 0.5. */
  readonly pressure: number;
}

export interface Stroke {
  readonly kind: "stroke";
  readonly id: string;
  readonly tool: BrushTool;
  /** A CSS color. Ignored by the eraser. */
  readonly color: string;
  /** Base width in inches, before pressure. */
  readonly width: number;
  readonly points: readonly Point[];
}

export const shapeKinds = ["circle", "square", "triangle", "star", "heart"] as const;
export type ShapeKind = (typeof shapeKinds)[number];

export const stickerKinds = ["sun", "cloud", "flower", "tree", "rainbow", "moon"] as const;
export type StickerKind = (typeof stickerKinds)[number];

/** A shape or sticker, placed by its center. Size is its width in inches. */
interface Placed {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly size: number;
}

export interface Shape extends Placed {
  readonly kind: "shape";
  readonly shape: ShapeKind;
  readonly color: string;
}

export interface Sticker extends Placed {
  readonly kind: "sticker";
  readonly sticker: StickerKind;
}

/** A paint-bucket fill: the filled area as a run-length mask over the picture box (see fill.ts). */
export interface Fill {
  readonly kind: "fill";
  readonly id: string;
  readonly color: string;
  readonly mask: FillMask;
}

export type Item = Stroke | Fill | Shape | Sticker;
export type PlacedItem = Shape | Sticker;

/** Shapes and stickers: the items that can be selected, moved and resized. */
export function isPlaced(item: Item): item is PlacedItem {
  return item.kind === "shape" || item.kind === "sticker";
}

export interface Layer {
  readonly id: string;
  readonly name: string;
  /** Hidden layers aren't shown, and aren't printed either. */
  readonly visible: boolean;
  /** Bottom to top, in the order they were added. */
  readonly items: readonly Item[];
}

/** A page's drawing. Layers are bottom to top. Junior mode always has exactly one. */
export interface Drawing {
  readonly layers: readonly Layer[];
}

/** Explorer mode can add up to this many layers. */
export const MAX_LAYERS = 4;

export const emptyDrawing: Drawing = {
  layers: [{ id: "layer-1", name: "Layer 1", visible: true, items: [] }],
};
