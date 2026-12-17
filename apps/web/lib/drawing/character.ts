import type { Box } from "@storybook-studio/book-layout";
import { renderLayer } from "./render";
import type { Drawing } from "./types";

// Saving a character (SS-75): cut the page's picture (the saved picture
// underneath plus what was drawn this session) out of a box, trim the empty
// edges, and export it as a PNG with a transparent background. Not AI and
// never a photo: only the drawn pixels.

/** Pixels per inch a character is saved at: sharp in the editor and in print at character sizes. */
export const CHARACTER_PX_PER_IN = 150;

/** Longest side of a saved character, in pixels. Bigger cut-outs are saved at a lower resolution. */
export const MAX_CHARACTER_PX = 1200;

/** Alpha at or below this counts as empty when trimming. */
const EMPTY_ALPHA = 8;

/** Pixels per inch to cut `area` out at: `CHARACTER_PX_PER_IN`, lowered so the longest side fits `MAX_CHARACTER_PX`. */
export function characterPxPerIn(area: Box): number {
  return Math.min(CHARACTER_PX_PER_IN, MAX_CHARACTER_PX / Math.max(area.width, area.height));
}

/** The smallest box holding every pixel that isn't (nearly) see-through, or null when there's none. */
export function opaqueBounds(rgba: Uint8ClampedArray, width: number, height: number): { x: number; y: number; width: number; height: number } | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if ((rgba[(y * width + x) * 4 + 3] ?? 0) > EMPTY_ALPHA) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

export interface CutOut {
  readonly png: Blob;
  /** Height over width. */
  readonly aspect: number;
}

function newCanvas(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  return c;
}

/**
 * Cut `area` (page inches, inside the picture box) out of the page's picture
 * in the browser: the saved picture (`base`, the page's PNG: 300 DPI from
 * the page's left bleed edge, `bleedHeightIn` tall) and each visible layer
 * on its own buffer (so the eraser cuts only its layer), as the print export
 * does. Null when the area holds nothing drawn.
 */
export async function cutOutCharacter(drawing: Drawing, area: Box, picture: Box, bleedHeightIn: number, base?: CanvasImageSource): Promise<CutOut | null> {
  const ppi = characterPxPerIn(area);
  const width = Math.max(1, Math.round(area.width * ppi));
  const height = Math.max(1, Math.round(area.height * ppi));
  const canvas = newCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("No 2D canvas context for the character");
  if (base !== undefined) {
    const size = base as { width?: unknown; height?: unknown };
    const baseH = typeof size.height === "number" ? size.height : 0;
    if (baseH > 0) {
      const basePpi = baseH / bleedHeightIn;
      ctx.drawImage(base, area.x * basePpi, area.y * basePpi, area.width * basePpi, area.height * basePpi, 0, 0, width, height);
    }
  }
  for (const layer of drawing.layers) {
    if (!layer.visible) continue;
    const buffer = newCanvas(width, height);
    const layerCtx = buffer.getContext("2d");
    if (!layerCtx) throw new Error("No 2D canvas context for a layer");
    renderLayer(layerCtx, layer, { pxPerIn: ppi, origin: { x: area.x, y: area.y }, clip: picture });
    ctx.drawImage(buffer, 0, 0);
  }
  const bounds = opaqueBounds(ctx.getImageData(0, 0, width, height).data, width, height);
  if (!bounds) return null;
  const out = newCanvas(bounds.width, bounds.height);
  const outCtx = out.getContext("2d");
  if (!outCtx) throw new Error("No 2D canvas context for the character");
  outCtx.drawImage(canvas, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height);
  const png = await new Promise<Blob>((resolve, reject) => out.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG export failed"))), "image/png"));
  return { png, aspect: bounds.height / bounds.width };
}
