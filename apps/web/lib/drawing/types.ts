import type { FillMask } from "./fill";

/** Freehand tools in the tool rail (Editor mockup). */
export const brushTools = ["crayon", "marker", "paint", "eraser"] as const;
export type BrushTool = (typeof brushTools)[number];

export function isBrushTool(tool: string): tool is BrushTool {
  return (brushTools as readonly string[]).includes(tool);
}

/**
 * Every tool: brushes, plus placing shapes and stickers (no freehand needed),
 * moving placed characters (SS-75), and cutting out part of the picture to
 * save as a character.
 */
export type Tool = BrushTool | "fill" | "shapes" | "stickers" | "characters" | "cutout";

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

/**
 * A character from the family's library (SS-75), placed by its center. Size
 * is its width in inches; its height follows the picture (`aspect`). The
 * picture is the character's own pixels, loaded in this tab: drawings live
 * only here until they're saved as the page's PNG, where it is baked in.
 */
export interface CharacterItem extends Placed {
  readonly kind: "character";
  /**
   * Where the picture came from: the character library (the default), or a
   * photo of a paper drawing (SS-74; then `characterId` is the paper
   * drawing's ID). Either way it is baked into the page's PNG when saved.
   */
  readonly source?: "paper";
  readonly characterId: string;
  readonly image: CanvasImageSource;
  /** Height over width of the picture. */
  readonly aspect: number;
  /** Mirrored left to right. */
  readonly flipped: boolean;
}

export type Item = Stroke | Fill | Shape | Sticker | CharacterItem;
export type PlacedItem = Shape | Sticker | CharacterItem;

/** Shapes, stickers and characters: the items that can be selected, moved and resized. */
export function isPlaced(item: Item): item is PlacedItem {
  return item.kind === "shape" || item.kind === "sticker" || item.kind === "character";
}

/** Half a placed item's width and height, in inches: shapes and stickers are square, characters follow their picture. */
export function halfExtents(item: PlacedItem): { readonly x: number; readonly y: number } {
  return { x: item.size / 2, y: item.kind === "character" ? (item.size * item.aspect) / 2 : item.size / 2 };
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
