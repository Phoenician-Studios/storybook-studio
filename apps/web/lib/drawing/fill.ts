import type { Box } from "@storybook-studio/book-layout";

/**
 * Paint-bucket fill. The tapped area is found on a raster of the active layer
 * (at FILL_PX_PER_IN), then kept as a run-length mask in page inches and drawn
 * with plain paths, so the screen and the 300 DPI print draw it the same way.
 */

/** Raster resolution for finding the area to fill. Enough for kid art, small enough to be quick. */
export const FILL_PX_PER_IN = 100;

/** Colors closer than this (0–255 per channel, summed) count as the same area, which absorbs anti-aliasing. */
const COLOR_TOLERANCE = 96;

export interface FillMask {
  /** The picture box the mask covers, in page inches. */
  readonly box: Box;
  /** Mask size in raster pixels. */
  readonly width: number;
  readonly height: number;
  /**
   * Row-major run lengths, alternating "not filled" and "filled", starting
   * with "not filled" (which may be 0). Compact for big flat areas.
   */
  readonly runs: readonly number[];
}

/**
 * Finds the area connected to (x, y) that matches its color, in an RGBA
 * buffer. Returns a mask (1 = fill) grown by one pixel, so the fill tucks
 * under the edge of the lines around it instead of leaving a pale halo.
 */
export function floodFill(pixels: Uint8ClampedArray, width: number, height: number, x: number, y: number): Uint8Array {
  const mask = new Uint8Array(width * height);
  if (x < 0 || y < 0 || x >= width || y >= height) return mask;
  const start = (y * width + x) * 4;
  const target = [pixels[start] ?? 0, pixels[start + 1] ?? 0, pixels[start + 2] ?? 0, pixels[start + 3] ?? 0];
  const transparent = (target[3] ?? 0) < 32;
  const matches = (i: number) => {
    const p = i * 4;
    const a = pixels[p + 3] ?? 0;
    // On empty paper, anything not see-through is a boundary.
    if (transparent) return a < 32;
    return (
      Math.abs((pixels[p] ?? 0) - (target[0] ?? 0)) +
        Math.abs((pixels[p + 1] ?? 0) - (target[1] ?? 0)) +
        Math.abs((pixels[p + 2] ?? 0) - (target[2] ?? 0)) +
        Math.abs(a - (target[3] ?? 0)) <=
      COLOR_TOLERANCE
    );
  };

  // Scanline flood fill: no recursion, so large areas can't overflow the stack.
  const stack: number[] = [x, y];
  while (stack.length > 0) {
    const sy = stack.pop() ?? 0;
    let sx = stack.pop() ?? 0;
    while (sx > 0 && !mask[sy * width + sx - 1] && matches(sy * width + sx - 1)) sx--;
    let above = false;
    let below = false;
    for (let cx = sx; cx < width; cx++) {
      const i = sy * width + cx;
      if (mask[i] || !matches(i)) break;
      mask[i] = 1;
      for (const [ny, flag] of [
        [sy - 1, "above"],
        [sy + 1, "below"],
      ] as const) {
        if (ny < 0 || ny >= height) continue;
        const ni = ny * width + cx;
        const open = !mask[ni] && matches(ni);
        const seen = flag === "above" ? above : below;
        if (open && !seen) stack.push(cx, ny);
        if (flag === "above") above = open;
        else below = open;
      }
    }
  }
  return grow(mask, width, height);
}

/** Grows the mask by one pixel in each direction. */
function grow(mask: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(mask);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      if (x > 0) out[y * width + x - 1] = 1;
      if (x < width - 1) out[y * width + x + 1] = 1;
      if (y > 0) out[(y - 1) * width + x] = 1;
      if (y < height - 1) out[(y + 1) * width + x] = 1;
    }
  }
  return out;
}

export function encodeRuns(mask: Uint8Array): number[] {
  const runs: number[] = [];
  let current = 0;
  let length = 0;
  for (const v of mask) {
    if (v === current) {
      length++;
    } else {
      runs.push(length);
      current = v;
      length = 1;
    }
  }
  runs.push(length);
  return runs;
}

export function decodeRuns(runs: readonly number[], size: number): Uint8Array {
  const mask = new Uint8Array(size);
  let i = 0;
  runs.forEach((length, n) => {
    if (n % 2 === 1) mask.fill(1, i, Math.min(size, i + length));
    i += length;
  });
  return mask;
}

/** Whether a mask fills anything at all. */
export function isEmptyMask(mask: FillMask): boolean {
  return mask.runs.every((length, n) => n % 2 === 0 || length === 0);
}

/**
 * The filled spans of a mask, row by row, as rectangles in page inches: what
 * the renderer draws. Spans that wrap past a row's end are split per row.
 */
export function maskRects(mask: FillMask): { x: number; y: number; width: number; height: number }[] {
  const rects: { x: number; y: number; width: number; height: number }[] = [];
  const px = mask.box.width / mask.width;
  const py = mask.box.height / mask.height;
  let i = 0;
  mask.runs.forEach((length, n) => {
    if (n % 2 === 1) {
      let start = i;
      const end = i + length;
      while (start < end) {
        const row = Math.floor(start / mask.width);
        const col = start % mask.width;
        const span = Math.min(end - start, mask.width - col);
        rects.push({ x: mask.box.x + col * px, y: mask.box.y + row * py, width: span * px, height: py });
        start += span;
      }
    }
    i += length;
  });
  return rects;
}
