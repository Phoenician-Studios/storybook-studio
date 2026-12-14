import { exportPixelSize, pageGeometry, PRINT_DPI, type LayoutId, type TrimId } from "@storybook-studio/book-layout";
import { renderDrawing, type DrawingContext } from "./render";
import type { Drawing } from "./types";

/**
 * Draws the page's picture for print: trim plus bleed at 300 DPI (for example
 * 2,625 × 2,625 px for 8.5 in), clipped to the layout's picture box, and
 * blank on a layout with no picture. Saving
 * the result to R2 is the next step of the plan (SS-73, after SS-32 and SS-61).
 */
export function renderForPrint<C extends { getContext(id: "2d"): DrawingContext | null }>(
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
  if (picture) renderDrawing(ctx, drawing, { pxPerIn: PRINT_DPI, origin: { x: 0, y: 0 }, clip: picture });
  return { canvas, width, height };
}

/** Exports the picture as a PNG at print resolution, in the browser. */
export async function exportPrintPng(drawing: Drawing, trim: TrimId, layout: LayoutId): Promise<Blob> {
  const { canvas } = renderForPrint((w, h) => new OffscreenCanvas(w, h), drawing, trim, layout);
  return canvas.convertToBlob({ type: "image/png" });
}
