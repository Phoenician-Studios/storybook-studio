/**
 * A plain RGB raster in floating point (0 to 1 per channel), and the masks
 * strokes and fills are drawn into before they are composited. No DOM and no
 * native code: the same arithmetic runs everywhere.
 */

export type Rgb = readonly [number, number, number];

/** How paint meets what is already there. */
export type BlendMode =
  /** A drawing app: paint covers what is under it. */
  | "over"
  /** Real paper: crayon and marker darken; light colours can't cover dark ones. */
  | "multiply";

export class Raster {
  readonly data: Float32Array;

  constructor(
    readonly width: number,
    readonly height: number,
    background: Rgb = [1, 1, 1],
  ) {
    this.data = new Float32Array(width * height * 3);
    for (let i = 0; i < width * height; i++) {
      this.data[i * 3] = background[0];
      this.data[i * 3 + 1] = background[1];
      this.data[i * 3 + 2] = background[2];
    }
  }

  get(x: number, y: number): Rgb {
    const i = (y * this.width + x) * 3;
    return [this.data[i] ?? 0, this.data[i + 1] ?? 0, this.data[i + 2] ?? 0];
  }

  /** Bilinear sample at a real-valued position, clamped to the edges. */
  sample(x: number, y: number, out: [number, number, number]): void {
    const w = this.width;
    const h = this.height;
    const fx = Math.min(Math.max(x - 0.5, 0), w - 1);
    const fy = Math.min(Math.max(y - 0.5, 0), h - 1);
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(x0 + 1, w - 1);
    const y1 = Math.min(y0 + 1, h - 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const d = this.data;
    for (let c = 0; c < 3; c++) {
      const a = d[(y0 * w + x0) * 3 + c] ?? 0;
      const b = d[(y0 * w + x1) * 3 + c] ?? 0;
      const e = d[(y1 * w + x0) * 3 + c] ?? 0;
      const f = d[(y1 * w + x1) * 3 + c] ?? 0;
      const top = a + (b - a) * tx;
      const bottom = e + (f - e) * tx;
      out[c] = top + (bottom - top) * ty;
    }
  }

  /** Paint one pixel with coverage `a` (0 to 1). */
  blend(index: number, colour: Rgb, a: number, mode: BlendMode): void {
    if (a <= 0) return;
    const alpha = a > 1 ? 1 : a;
    const i = index * 3;
    const d = this.data;
    for (let c = 0; c < 3; c++) {
      const under = d[i + c] ?? 0;
      const paint = colour[c] ?? 0;
      d[i + c] = mode === "over" ? under + (paint - under) * alpha : under * (1 - alpha * (1 - paint));
    }
  }

  /** 8-bit RGBA, rounded and clamped, for hashing and encoding. */
  toRgba(): Uint8Array {
    const n = this.width * this.height;
    const out = new Uint8Array(n * 4);
    const d = this.data;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 3; c++) {
        const v = Math.round((d[i * 3 + c] ?? 0) * 255);
        out[i * 4 + c] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
      out[i * 4 + 3] = 255;
    }
    return out;
  }
}

/** A coverage mask over a rectangle of a raster. */
export class Mask {
  readonly data: Float32Array;

  constructor(
    readonly x0: number,
    readonly y0: number,
    readonly width: number,
    readonly height: number,
  ) {
    this.data = new Float32Array(Math.max(0, width) * Math.max(0, height));
  }

  /** Antialiased disc, keeping the larger coverage where it overlaps. */
  disc(cx: number, cy: number, r: number, strength: number): void {
    const minX = Math.max(this.x0, Math.floor(cx - r - 1));
    const maxX = Math.min(this.x0 + this.width - 1, Math.ceil(cx + r + 1));
    const minY = Math.max(this.y0, Math.floor(cy - r - 1));
    const maxY = Math.min(this.y0 + this.height - 1, Math.ceil(cy + r + 1));
    for (let y = minY; y <= maxY; y++) {
      const dy = y + 0.5 - cy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x + 0.5 - cx;
        const cover = r + 0.5 - Math.sqrt(dx * dx + dy * dy);
        if (cover <= 0) continue;
        const v = (cover > 1 ? 1 : cover) * strength;
        const i = (y - this.y0) * this.width + (x - this.x0);
        if (v > (this.data[i] ?? 0)) this.data[i] = v;
      }
    }
  }

  /** Multiply this mask by another over the same rectangle. */
  multiply(other: Mask): void {
    if (other.x0 !== this.x0 || other.y0 !== this.y0 || other.width !== this.width || other.height !== this.height) {
      throw new Error("masks must cover the same rectangle");
    }
    for (let i = 0; i < this.data.length; i++) this.data[i] = (this.data[i] ?? 0) * (other.data[i] ?? 0);
  }
}

/** Fill a polygon (even-odd rule) into a mask, at full coverage. */
export function polygonMask(points: readonly (readonly [number, number])[], mask: Mask): void {
  const n = points.length;
  if (n < 3) return;
  const xs: number[] = [];
  for (let y = mask.y0; y < mask.y0 + mask.height; y++) {
    const sy = y + 0.5;
    xs.length = 0;
    for (let i = 0; i < n; i++) {
      const a = points[i] as readonly [number, number];
      const b = points[(i + 1) % n] as readonly [number, number];
      if (a[1] <= sy === b[1] <= sy) continue;
      xs.push(a[0] + ((sy - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const from = Math.max(mask.x0, Math.ceil((xs[k] ?? 0) - 0.5));
      const to = Math.min(mask.x0 + mask.width - 1, Math.floor((xs[k + 1] ?? 0) - 0.5));
      const row = (y - mask.y0) * mask.width - mask.x0;
      for (let x = from; x <= to; x++) mask.data[row + x] = 1;
    }
  }
}
