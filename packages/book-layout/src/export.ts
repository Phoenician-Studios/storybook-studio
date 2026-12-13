import { pageGeometry, type LayoutId } from "./layouts";
import type { TrimId } from "./trim";
import { PRINT_DPI, inchesToPixels } from "./units";

/** Pixel size of a page (or spread) exported for print: trim plus bleed at `dpi`. */
export function exportPixelSize(
  trim: TrimId,
  layout: LayoutId,
  dpi: number = PRINT_DPI,
): { width: number; height: number } {
  const { bleedBox } = pageGeometry(trim, layout);
  return { width: inchesToPixels(bleedBox.width, dpi), height: inchesToPixels(bleedBox.height, dpi) };
}
