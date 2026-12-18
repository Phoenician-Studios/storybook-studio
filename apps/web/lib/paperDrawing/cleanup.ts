import type { Orientation } from "@storybook-studio/db/access";
import type { Rgba } from "./png";

// The pixel steps of the paper-drawing clean-up (SS-74) that Cloudflare
// Images can't do: turning the photo upright (its EXIF orientation is read
// before the metadata is removed), finding the sheet of paper, de-skewing it
// by any small angle (Images only rotates by 90°), cropping to it, and
// evening out the paper's background (shadows, grey light). Colour boost and
// the final encoding are Cloudflare Images' (processor.ts).
//
// Plain arithmetic on pixels: it finds the brightest large region (the
// paper) and the drawn marks. It never looks for, detects or recognizes
// faces or people.

function rgba(width: number, height: number): Rgba {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

/** Turn a picture upright from its EXIF orientation (1 upright, 2–8 mirrored and/or rotated). */
export function orient(image: Rgba, orientation: Orientation): Rgba {
  if (orientation === 1) return image;
  const { width: w, height: h, data } = image;
  const swap = orientation >= 5;
  const out = rgba(swap ? h : w, swap ? w : h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let nx: number;
      let ny: number;
      switch (orientation) {
        case 2:
          nx = w - 1 - x;
          ny = y;
          break;
        case 3:
          nx = w - 1 - x;
          ny = h - 1 - y;
          break;
        case 4:
          nx = x;
          ny = h - 1 - y;
          break;
        case 5:
          nx = y;
          ny = x;
          break;
        case 6:
          nx = h - 1 - y;
          ny = x;
          break;
        case 7:
          nx = h - 1 - y;
          ny = w - 1 - x;
          break;
        default:
          nx = y;
          ny = w - 1 - x;
      }
      const from = (y * w + x) * 4;
      const to = (ny * out.width + nx) * 4;
      out.data[to] = data[from] ?? 0;
      out.data[to + 1] = data[from + 1] ?? 0;
      out.data[to + 2] = data[from + 2] ?? 0;
      out.data[to + 3] = data[from + 3] ?? 255;
    }
  }
  return out;
}

function luminance(data: Uint8ClampedArray, i: number): number {
  return 0.299 * (data[i] ?? 0) + 0.587 * (data[i + 1] ?? 0) + 0.114 * (data[i + 2] ?? 0);
}

/** Otsu's threshold over a 256-bin histogram. */
export function otsuThreshold(histogram: readonly number[]): number {
  const total = histogram.reduce((a, b) => a + b, 0);
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * (histogram[i] ?? 0);
  let sumB = 0;
  let weightB = 0;
  let best = 0;
  let threshold = 128;
  for (let t = 0; t < 256; t++) {
    weightB += histogram[t] ?? 0;
    if (weightB === 0) continue;
    const weightF = total - weightB;
    if (weightF === 0) break;
    sumB += t * (histogram[t] ?? 0);
    const meanB = sumB / weightB;
    const meanF = (sum - sumB) / weightF;
    const between = weightB * weightF * (meanB - meanF) ** 2;
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

function cross(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/** Convex hull (monotone chain), counter-clockwise. */
export function convexHull(points: readonly Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length < 3) return sorted;
  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Where the sheet of paper is: its center, size and tilt (radians), in the picture's pixels. */
export interface Sheet {
  readonly cx: number;
  readonly cy: number;
  readonly width: number;
  readonly height: number;
  /** How far the sheet is turned, in radians; de-skewing turns it back. */
  readonly angle: number;
}

/** Largest tilt treated as a skew (about 20°). A bigger one is left alone. */
export const maxSkew = (20 * Math.PI) / 180;

/**
 * The smallest-area rectangle around the hull, among the hull's edge
 * directions (rotating calipers), with its angle folded to (-45°, 45°].
 */
export function minAreaRect(hull: readonly Point[]): Sheet | null {
  if (hull.length < 3) return null;
  let best: Sheet | null = null;
  let bestArea = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    const theta = Math.atan2(b.y - a.y, b.x - a.x);
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of hull) {
      const u = p.x * cos + p.y * sin;
      const v = -p.x * sin + p.y * cos;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea) {
      bestArea = area;
      const cu = (minU + maxU) / 2;
      const cv = (minV + maxV) / 2;
      let angle = theta;
      let width = maxU - minU;
      let height = maxV - minV;
      // Fold to a small angle: a rectangle turned by 90° is the same rectangle with its sides swapped.
      while (angle > Math.PI / 4) {
        angle -= Math.PI / 2;
        [width, height] = [height, width];
      }
      while (angle <= -Math.PI / 4) {
        angle += Math.PI / 2;
        [width, height] = [height, width];
      }
      best = { cx: cu * cos - cv * sin, cy: cu * sin + cv * cos, width, height, angle };
    }
  }
  return best;
}

/** Longest side of the small copy the sheet is looked for on. */
const analysisSize = 400;

/**
 * Find the sheet of paper: the bright region (above Otsu's threshold) on a
 * small copy, its hull's smallest rectangle, scaled back up. Null when there
 * is no clear sheet (it fills nearly all of the picture, as in a scan, or
 * too little of it), or its tilt is beyond `maxSkew`.
 */
export function findSheet(image: Rgba): Sheet | null {
  const scale = Math.min(1, analysisSize / Math.max(image.width, image.height));
  const w = Math.max(1, Math.round(image.width * scale));
  const h = Math.max(1, Math.round(image.height * scale));
  const lum = new Float32Array(w * h);
  const histogram = new Array<number>(256).fill(0);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = Math.min(image.width - 1, Math.floor(x / scale));
      const sy = Math.min(image.height - 1, Math.floor(y / scale));
      const l = luminance(image.data, (sy * image.width + sx) * 4);
      lum[y * w + x] = l;
      histogram[Math.round(l)]! += 1;
    }
  }
  const threshold = otsuThreshold(histogram);
  // The paper's outline: the first and last bright pixel of each row.
  const edge: Point[] = [];
  let bright = 0;
  for (let y = 0; y < h; y++) {
    let first = -1;
    let last = -1;
    for (let x = 0; x < w; x++) {
      if ((lum[y * w + x] ?? 0) > threshold) {
        bright++;
        if (first < 0) first = x;
        last = x;
      }
    }
    if (first >= 0) {
      edge.push({ x: first, y }, { x: last + 1, y }, { x: first, y: y + 1 }, { x: last + 1, y: y + 1 });
    }
  }
  const share = bright / (w * h);
  if (share < 0.15) return null;
  const rect = minAreaRect(convexHull(edge));
  if (rect === null) return null;
  const covered = (rect.width * rect.height) / (w * h);
  // A scan (or a photo filling the frame with paper) has no edge to straighten to.
  if (covered > 0.97 || covered < 0.15) return null;
  if (Math.abs(rect.angle) > maxSkew) return null;
  return { cx: rect.cx / scale, cy: rect.cy / scale, width: rect.width / scale, height: rect.height / scale, angle: rect.angle };
}

/** How much of the sheet's edge to leave off (shadows, the paper's rim), as a share of each side. */
const edgeInset = 0.02;

/**
 * Cut the sheet out, turned straight: each output pixel samples the source
 * (bilinear) along the sheet's own axes, so de-skew and crop are one step.
 * Outside the source is white.
 */
export function straighten(image: Rgba, sheet: Sheet): Rgba {
  const width = Math.max(1, Math.round(sheet.width * (1 - 2 * edgeInset)));
  const height = Math.max(1, Math.round(sheet.height * (1 - 2 * edgeInset)));
  const out = rgba(width, height);
  const cos = Math.cos(sheet.angle);
  const sin = Math.sin(sheet.angle);
  const { data, width: sw, height: sh } = image;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = x - width / 2 + 0.5;
      const v = y - height / 2 + 0.5;
      const sx = sheet.cx + u * cos - v * sin - 0.5;
      const sy = sheet.cy + u * sin + v * cos - 0.5;
      const o = (y * width + x) * 4;
      if (sx < 0 || sy < 0 || sx > sw - 1 || sy > sh - 1) {
        out.data[o] = 255;
        out.data[o + 1] = 255;
        out.data[o + 2] = 255;
        out.data[o + 3] = 255;
        continue;
      }
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(sw - 1, x0 + 1);
      const y1 = Math.min(sh - 1, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      for (let c = 0; c < 4; c++) {
        const a = data[(y0 * sw + x0) * 4 + c] ?? 0;
        const b = data[(y0 * sw + x1) * 4 + c] ?? 0;
        const d = data[(y1 * sw + x0) * 4 + c] ?? 0;
        const e = data[(y1 * sw + x1) * 4 + c] ?? 0;
        out.data[o + c] = (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy;
      }
    }
  }
  return out;
}

/** Side of the blocks the paper's brightness is estimated over, in pixels. */
const backgroundBlock = 32;

/**
 * Even out the paper: estimate the paper's brightness in each block (a high
 * percentile, so the drawing itself doesn't count), smooth it, and divide
 * every pixel by it, so the paper turns white under shadows and grey light
 * while the marks keep their colour. Near-white goes fully white. Works in
 * place: the picture passed in is changed and returned.
 */
export function whitenBackground(image: Rgba): Rgba {
  const { width, height, data } = image;
  const bw = Math.max(1, Math.ceil(width / backgroundBlock));
  const bh = Math.max(1, Math.ceil(height / backgroundBlock));
  const level = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const values: number[] = [];
      for (let y = by * backgroundBlock; y < Math.min(height, (by + 1) * backgroundBlock); y += 2) {
        for (let x = bx * backgroundBlock; x < Math.min(width, (bx + 1) * backgroundBlock); x += 2) {
          values.push(luminance(data, (y * width + x) * 4));
        }
      }
      values.sort((a, b) => a - b);
      level[by * bw + bx] = values[Math.floor(values.length * 0.9)] ?? 255;
    }
  }
  // Smooth the levels (3×3 max, then mean), so a block mostly covered by drawing borrows its neighbours' paper.
  const maxed = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      let m = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = bx + dx;
          const ny = by + dy;
          if (nx >= 0 && ny >= 0 && nx < bw && ny < bh) m = Math.max(m, level[ny * bw + nx] ?? 0);
        }
      }
      maxed[by * bw + bx] = m;
    }
  }
  // In place: each pixel depends only on itself and the levels measured above, so no second copy is needed.
  const out = image;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Bilinear between block centres.
      const gx = Math.min(bw - 1, Math.max(0, (x + 0.5) / backgroundBlock - 0.5));
      const gy = Math.min(bh - 1, Math.max(0, (y + 0.5) / backgroundBlock - 0.5));
      const x0 = Math.floor(gx);
      const y0 = Math.floor(gy);
      const x1 = Math.min(bw - 1, x0 + 1);
      const y1 = Math.min(bh - 1, y0 + 1);
      const fx = gx - x0;
      const fy = gy - y0;
      const paper =
        ((maxed[y0 * bw + x0] ?? 255) * (1 - fx) + (maxed[y0 * bw + x1] ?? 255) * fx) * (1 - fy) +
        ((maxed[y1 * bw + x0] ?? 255) * (1 - fx) + (maxed[y1 * bw + x1] ?? 255) * fx) * fy;
      const gain = 255 / Math.max(48, paper);
      const i = (y * width + x) * 4;
      let r = (data[i] ?? 0) * gain;
      let g = (data[i + 1] ?? 0) * gain;
      let b = (data[i + 2] ?? 0) * gain;
      // Paper-coloured pixels (bright, nearly grey) go white.
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      if (min > 225 && max - min < 30) {
        r = 255;
        g = 255;
        b = 255;
      }
      out.data[i] = r;
      out.data[i + 1] = g;
      out.data[i + 2] = b;
      out.data[i + 3] = 255;
    }
  }
  return out;
}

/** On an upright picture: find the sheet, de-skew and crop to it (when there is one), and whiten the paper. */
export function cleanUpPixels(image: Rgba): Rgba {
  const sheet = findSheet(image);
  const straight = sheet ? straighten(image, sheet) : image;
  return whitenBackground(straight);
}
