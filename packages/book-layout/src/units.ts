import type { Box } from "./box";

/** Print resolution. Product plan §5: print files are rendered at 300 DPI. */
export const PRINT_DPI = 300;

/** Inches to whole pixels at `dpi`. */
export function inchesToPixels(inches: number, dpi: number = PRINT_DPI): number {
  if (!Number.isFinite(inches) || inches < 0) {
    throw new RangeError("inches must be a finite, non-negative number");
  }
  if (!Number.isFinite(dpi) || dpi <= 0) {
    throw new RangeError("dpi must be a finite, positive number");
  }
  return Math.round(inches * dpi);
}

/** A box in whole pixels at `dpi`. Edges are rounded, so adjacent boxes stay adjacent. */
export function boxToPixels(b: Box, dpi: number = PRINT_DPI): Box {
  const left = inchesToPixels(b.x, dpi);
  const top = inchesToPixels(b.y, dpi);
  const right = inchesToPixels(b.x + b.width, dpi);
  const bottom = inchesToPixels(b.y + b.height, dpi);
  return { x: left, y: top, width: right - left, height: bottom - top };
}
