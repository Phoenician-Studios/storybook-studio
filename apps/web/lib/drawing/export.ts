import { exportPixelSize, pageGeometry, PRINT_DPI, type LayoutId, type TrimId } from "@storybook-studio/book-layout";
import { renderLayer, type DrawingContext } from "./render";
import type { Drawing } from "./types";

/** A canvas the export can draw on and stack: a browser canvas, an OffscreenCanvas or a test fake. */
export interface ExportCanvas<C> {
  getContext(id: "2d"): (DrawingContext & { drawImage(image: C, dx: number, dy: number): void }) | null;
}

/**
 * Draws the page's picture for print: trim plus bleed at 300 DPI (for example
 * 2,625 × 2,625 px for 8.5 in), clipped to the layout's picture box, and
 * blank on a layout with no picture. Each visible layer is drawn on its own
 * buffer and stacked, as on screen, so the eraser only cuts its own layer.
 * Hidden layers aren't printed. The editor saves this PNG as the page's
 * drawing (`useDrawingAutosave`, SS-73 step 4).
 */
export function renderForPrint<C extends ExportCanvas<C>>(
  createCanvas: (width: number, height: number) => C,
  drawing: Drawing,
  trim: TrimId,
  layout: LayoutId,
): { canvas: C; width: number; height: number } {
  const { width, height } = exportPixelSize(trim, layout);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("No 2D canvas context for the print export");
  const { picture } = pageGeometry(trim, layout);
  // A words-only page shows no drawing, so it prints none either.
  if (!picture) return { canvas, width, height };
  const view = { pxPerIn: PRINT_DPI, origin: { x: 0, y: 0 }, clip: picture };
  for (const layer of drawing.layers) {
    if (!layer.visible) continue;
    const buffer = createCanvas(width, height);
    const layerCtx = buffer.getContext("2d");
    if (!layerCtx) throw new Error("No 2D canvas context for a layer");
    renderLayer(layerCtx, layer, view);
    ctx.drawImage(buffer, 0, 0);
  }
  return { canvas, width, height };
}

/** Exports the picture as a PNG at print resolution, in the browser. */
export async function exportPrintPng(drawing: Drawing, trim: TrimId, layout: LayoutId): Promise<Blob> {
  const { canvas } = renderForPrint((w, h) => new OffscreenCanvas(w, h), drawing, trim, layout);
  return canvas.convertToBlob({ type: "image/png" });
}
