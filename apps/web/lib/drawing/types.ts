/** Drawing tools in the tool rail (Editor mockup). Fill, shapes and stickers come next. */
export const brushTools = ["crayon", "marker", "paint", "eraser"] as const;
export type BrushTool = (typeof brushTools)[number];

/** A point on the page, in inches from the page's bleed edge (as in book-layout). */
export interface Point {
  readonly x: number;
  readonly y: number;
  /** 0–1. Pens report it; mouse and most fingers don't, so they get 0.5. */
  readonly pressure: number;
}

export interface Stroke {
  readonly id: string;
  readonly tool: BrushTool;
  /** A CSS color. Ignored by the eraser. */
  readonly color: string;
  /** Base width in inches, before pressure. */
  readonly width: number;
  readonly points: readonly Point[];
}

/** A page's drawing: strokes in the order they were drawn. */
export interface Drawing {
  readonly strokes: readonly Stroke[];
}

export const emptyDrawing: Drawing = { strokes: [] };
