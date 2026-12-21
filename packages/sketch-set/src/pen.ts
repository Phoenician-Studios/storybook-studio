/**
 * The hand that draws: strokes and fills on a raster with the age style's
 * wobble, gaps and spill-over, in the chosen brush. Subjects call this; they
 * never touch pixels.
 */
import { type Path, type Point, bounds, closeStroke, grow, resample, wobble, zigzag } from "./geometry.js";
import { noise1d } from "./noise.js";
import { Mask, type Raster, type Rgb, polygonMask } from "./raster.js";
import type { Rng } from "./rng.js";
import type { AgeStyle, Brush, Kit } from "./style.js";

export interface StrokeOptions {
  readonly brush?: Brush;
  /** Width in pixels per 1,000 px; defaults to the style's line width. */
  readonly width?: number;
  /** Multiply the style's wobble (0 for a ruler-straight line). */
  readonly wobbleScale?: number;
}

export interface FillOptions {
  readonly brush?: Brush;
  /** Override the kit's fill method. */
  readonly method?: "flat" | "scribble";
  /** Override the style's spacing between colouring passes. */
  readonly spacing?: number;
  /** Override the colouring angle (radians). */
  readonly angle?: number;
}

export class Pen {
  /** Pixels per 1,000 px of the shorter canvas side. */
  readonly u: number;

  constructor(
    readonly raster: Raster,
    readonly grain: Float32Array,
    readonly style: AgeStyle,
    readonly kit: Kit,
    readonly rng: Rng,
  ) {
    this.u = Math.min(raster.width, raster.height) / 1000;
  }

  /** An open stroke along a path. */
  line(path: readonly Point[], colour: Rgb, opts: StrokeOptions = {}): void {
    const brush = opts.brush ?? this.kit.outline;
    const width = (opts.width ?? this.style.lineWidth) * this.u;
    const ws = (opts.wobbleScale ?? 1) * this.u;
    const w = this.style.wobble;
    const dense = resample(path, Math.max(1.5, width * 0.3));
    const drawn = ws > 0 ? wobble(dense, { amp: w.amp * ws, tremor: w.tremor * ws, wavelength: w.wavelength * this.u }, this.rng) : dense;
    for (const piece of this.breakUp(drawn)) this.paintStroke(piece, colour, brush, width);
  }

  /** The outline of a closed shape, closing (or not) the way a child does. */
  outline(poly: readonly Point[], colour: Rgb, opts: StrokeOptions = {}): void {
    const gap = this.style.closureGap * this.u * (this.rng.chance(0.5) ? 1 : -1);
    this.line(closeStroke(poly, gap, this.rng), colour, opts);
  }

  /** Colour in a closed shape. Returns false if the child didn't bother this time. */
  fill(poly: readonly Point[], colour: Rgb, opts: FillOptions = {}, always = false): boolean {
    if (!always && !this.rng.chance(this.style.fillChance)) return false;
    const brush = opts.brush ?? this.kit.fill;
    const method = opts.method ?? (brush.name === "bucket" ? "flat" : this.kit.fillMethod);
    const box = bounds(poly);
    if (method === "flat") {
      const mask = this.maskFor(box, 1);
      polygonMask(poly, mask);
      this.composite(mask, colour, brush);
      return true;
    }
    const strokeW = Math.max(4, this.style.lineWidth * 1.4) * this.u;
    const spacing = strokeW * (opts.spacing ?? this.style.fillSpacing);
    const angle = opts.angle ?? this.rng.range(-0.9, 0.9);
    const clip = this.maskFor(box, strokeW + box.w * this.style.overshoot + 4);
    polygonMask(grow(poly, 1 + this.style.overshoot * this.rng.range(0.4, 1.4)), clip);
    const scribble = resample(zigzag(box, angle, spacing, strokeW * 2, this.rng), Math.max(1.5, strokeW * 0.3));
    const w = this.style.wobble;
    const drawn = wobble(scribble, { amp: w.amp * this.u * 0.6, tremor: w.tremor * this.u, wavelength: w.wavelength * this.u }, this.rng);
    const mask = this.maskFor(box, strokeW + box.w * this.style.overshoot + 4);
    this.stamp(drawn, mask, strokeW, brush.taper);
    mask.multiply(clip);
    this.composite(mask, colour, brush);
    return true;
  }

  /** Parallel hatching over the part of a shape away from the light (older children shade). */
  hatch(poly: readonly Point[], colour: Rgb, side: "left" | "right", brush: Brush = this.kit.fine): void {
    const box = bounds(poly);
    const shadeW = box.w * 0.38;
    const sx = side === "left" ? box.x : box.x + box.w - shadeW;
    const clip = this.maskFor(box, 2);
    polygonMask(poly, clip);
    const strokeW = Math.max(2, this.style.lineWidth * 0.45) * this.u;
    const mask = this.maskFor(box, 2);
    const lines = zigzag({ x: sx, y: box.y, w: shadeW, h: box.h }, 0.8, strokeW * 2.2, strokeW, this.rng);
    this.stamp(resample(lines, 1.5), mask, strokeW, true);
    // Keep the hatching inside the shaded strip.
    for (let y = 0; y < mask.height; y++) {
      for (let x = 0; x < mask.width; x++) {
        const px = mask.x0 + x;
        if (px < sx || px > sx + shadeW) mask.data[y * mask.width + x] = 0;
      }
    }
    mask.multiply(clip);
    this.composite(mask, colour, { ...brush, opacity: brush.opacity * 0.55 });
  }

  private breakUp(path: Path): Path[] {
    if (this.style.breaks <= 0 || path.length < 20) return [path];
    const pieces: Path[] = [];
    let start = 0;
    for (let i = 10; i < path.length - 10; i += 10) {
      if (this.rng.chance(this.style.breaks * 0.25)) {
        pieces.push(path.slice(start, i));
        start = i + this.rng.int(2, 6);
      }
    }
    pieces.push(path.slice(Math.min(start, path.length - 1)));
    return pieces.filter((p) => p.length > 1);
  }

  private maskFor(box: { x: number; y: number; w: number; h: number }, pad: number): Mask {
    const x0 = Math.max(0, Math.floor(box.x - pad));
    const y0 = Math.max(0, Math.floor(box.y - pad));
    const x1 = Math.min(this.raster.width, Math.ceil(box.x + box.w + pad));
    const y1 = Math.min(this.raster.height, Math.ceil(box.y + box.h + pad));
    return new Mask(x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0));
  }

  private stamp(path: readonly Point[], mask: Mask, width: number, taper: boolean): void {
    const seed = this.rng.int(0, 0x7fffffff);
    const n = path.length;
    for (let i = 0; i < n; i++) {
      const p = path[i] as Point;
      let r = (width / 2) * (0.88 + 0.12 * noise1d(seed, i / 12));
      if (taper) {
        const end = Math.min(i, n - 1 - i);
        if (end < 6) r *= 0.45 + (0.55 * end) / 6;
      }
      mask.disc(p[0], p[1], Math.max(0.6, r), 1);
    }
  }

  private paintStroke(path: readonly Point[], colour: Rgb, brush: Brush, width: number): void {
    const mask = this.maskFor(bounds(path), width + 3);
    this.stamp(path, mask, width, brush.taper);
    this.composite(mask, colour, brush);
  }

  private composite(mask: Mask, colour: Rgb, brush: Brush): void {
    const { width: rw } = this.raster;
    // Each stroke is a little lighter or darker, like a real crayon.
    const shade = 1 + this.rng.range(-0.05, 0.05);
    const c: Rgb = [Math.min(1, colour[0] * shade), Math.min(1, colour[1] * shade), Math.min(1, colour[2] * shade)];
    let low = 0;
    let high = 0;
    if (brush.grain) {
      const lift = this.style.heavyPressure ? 0.16 : 0;
      low = brush.grain[0] - lift;
      high = brush.grain[1] - lift;
    }
    for (let y = 0; y < mask.height; y++) {
      for (let x = 0; x < mask.width; x++) {
        const m = mask.data[y * mask.width + x] ?? 0;
        if (m <= 0) continue;
        const idx = (mask.y0 + y) * rw + mask.x0 + x;
        let a = m * brush.opacity;
        if (brush.grain) {
          const g = this.grain[idx] ?? 0;
          a *= g <= low ? 0 : g >= high ? 1 : (g - low) / (high - low);
        }
        this.raster.blend(idx, c, a, brush.blend);
      }
    }
  }
}
