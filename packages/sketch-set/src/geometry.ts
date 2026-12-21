/**
 * Paths for hand-drawn shapes. A shape starts as an ideal path (a circle, a
 * box, a line), is resampled densely, then pushed sideways by smooth noise so
 * it wobbles like a child's line. Closed shapes may not quite close.
 */
import { noise1d } from "./noise.js";
import type { Rng } from "./rng.js";

export type Point = readonly [number, number];
export type Path = Point[];

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Resample a path to points roughly `step` apart. */
export function resample(path: readonly Point[], step: number): Path {
  const out: Path = [];
  if (path.length === 0) return out;
  out.push(path[0] as Point);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1] as Point;
    const b = path[i] as Point;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      out.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t)]);
    }
  }
  return out;
}

export interface Wobble {
  /** Slow sideways drift, in pixels. */
  readonly amp: number;
  /** Fast shake, in pixels. */
  readonly tremor: number;
  /** Pixels per wobble cycle. */
  readonly wavelength: number;
}

/** Push each point of a densely sampled path sideways by smooth noise. */
export function wobble(path: readonly Point[], w: Wobble, rng: Rng): Path {
  if (path.length < 2) return path.slice();
  const seedA = rng.int(0, 0x7fffffff);
  const seedB = rng.int(0, 0x7fffffff);
  const out: Path = [];
  let s = 0;
  for (let i = 0; i < path.length; i++) {
    const p = path[i] as Point;
    const prev = path[Math.max(0, i - 1)] as Point;
    const next = path[Math.min(path.length - 1, i + 1)] as Point;
    if (i > 0) s += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    let tx = next[0] - prev[0];
    let ty = next[1] - prev[1];
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl;
    ty /= tl;
    const off = w.amp * noise1d(seedA, s / Math.max(1, w.wavelength)) + w.tremor * noise1d(seedB, s / 3);
    out.push([p[0] - ty * off, p[1] + tx * off]);
  }
  return out;
}

/** An ellipse from angle `a0` sweeping `sweep` radians. */
export function ellipseArc(cx: number, cy: number, rx: number, ry: number, a0: number, sweep: number, step = 4): Path {
  const len = Math.abs(sweep) * Math.max(rx, ry);
  const n = Math.max(8, Math.ceil(len / step));
  const out: Path = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    out.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
  }
  return out;
}

/** A closed ellipse polygon (for fills), not repeating its first point. */
export function ellipse(cx: number, cy: number, rx: number, ry: number, step = 4): Path {
  const path = ellipseArc(cx, cy, rx, ry, 0, Math.PI * 2, step);
  path.pop();
  return path;
}

/** A blob: an ellipse whose radius bumps in and out `lobes` times (clouds, bushes, treetops). */
export function blob(cx: number, cy: number, rx: number, ry: number, lobes: number, depth: number, phase: number, step = 4): Path {
  const n = Math.max(24, Math.ceil((Math.PI * 2 * Math.max(rx, ry)) / step));
  const out: Path = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const r = 1 + depth * Math.abs(Math.sin((a * lobes) / 2 + phase));
    out.push([cx + Math.cos(a) * rx * r, cy + Math.sin(a) * ry * r]);
  }
  return out;
}

export function rect(x: number, y: number, w: number, h: number): Path {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
}

/** Close a polygon as a stroke path: back to the start, with a child's gap or overlap. */
export function closeStroke(poly: readonly Point[], gap: number, rng: Rng): Path {
  const dense = resample([...poly, poly[0] as Point], 3);
  // gap > 0 leaves an opening; gap < 0 overshoots past the start.
  const cut = Math.round((Math.abs(gap) * rng.range(0.4, 1)) / 3);
  if (gap > 0) return dense.slice(0, Math.max(2, dense.length - cut));
  return [...dense, ...dense.slice(1, 1 + cut)];
}

export function translate(path: readonly Point[], dx: number, dy: number): Path {
  return path.map((p) => [p[0] + dx, p[1] + dy] as const);
}

export function rotate(path: readonly Point[], cx: number, cy: number, angle: number): Path {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return path.map((p) => {
    const x = p[0] - cx;
    const y = p[1] - cy;
    return [cx + x * c - y * s, cy + x * s + y * c] as const;
  });
}

/** Scale a polygon about its centroid (used to let fills spill over the lines). */
export function grow(path: readonly Point[], factor: number): Path {
  let cx = 0;
  let cy = 0;
  for (const p of path) {
    cx += p[0];
    cy += p[1];
  }
  cx /= path.length || 1;
  cy /= path.length || 1;
  return path.map((p) => [cx + (p[0] - cx) * factor, cy + (p[1] - cy) * factor] as const);
}

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export function bounds(path: readonly Point[]): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of path) {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * A back-and-forth zigzag across a box at an angle: how a child colours in.
 * `spacing` is the distance between passes; `jitter` makes the turns uneven.
 */
export function zigzag(box: Box, angle: number, spacing: number, jitter: number, rng: Rng): Path {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const half = Math.hypot(box.w, box.h) / 2 + spacing;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const out: Path = [];
  let side = 1;
  for (let v = -half; v <= half; v += spacing * rng.range(0.7, 1.3)) {
    const u = side * (half + rng.range(-jitter, jitter));
    // (u, v) in the rotated frame: u along the stroke, v across it.
    out.push([cx + u * c - v * s, cy + u * s + v * c]);
    side = -side;
  }
  return out;
}

/** A tangled random-walk scribble inside a box. */
export function tangle(box: Box, points: number, stepLen: number, rng: Rng): Path {
  const out: Path = [];
  let x = box.x + box.w * rng.range(0.3, 0.7);
  let y = box.y + box.h * rng.range(0.3, 0.7);
  let heading = rng.range(0, Math.PI * 2);
  for (let i = 0; i < points; i++) {
    heading += rng.gauss() * 0.9;
    x += Math.cos(heading) * stepLen;
    y += Math.sin(heading) * stepLen;
    // Turn back toward the middle near the edges.
    if (x < box.x || x > box.x + box.w || y < box.y || y > box.y + box.h) {
      heading = Math.atan2(box.y + box.h / 2 - y, box.x + box.w / 2 - x) + rng.gauss() * 0.4;
      x = clamp(x, box.x, box.x + box.w);
      y = clamp(y, box.y, box.y + box.h);
    }
    out.push([x, y]);
  }
  return out;
}
