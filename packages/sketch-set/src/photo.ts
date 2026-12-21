/**
 * "Photographed paper", made with arithmetic only: a sheet of paper with a
 * drawing on it is placed on a table surface at an angle and in perspective,
 * then lit unevenly, shadowed, colour-cast, softened and given sensor noise.
 * The JPEG encoder adds the compression artefacts. No photo of anything is
 * used at any point.
 */
import { clamp } from "./geometry.js";
import { fbm, valueNoise } from "./noise.js";
import { Raster, type Rgb } from "./raster.js";
import type { Rng } from "./rng.js";

export const paperKinds = ["white", "cream", "lined", "grey_recycled"] as const;
export type PaperKind = (typeof paperKinds)[number];

export const surfaces = ["wood", "grey_table", "dark_table", "light_counter"] as const;
export type Surface = (typeof surfaces)[number];

export interface Capture {
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly paper: PaperKind;
  readonly surface: Surface;
  /** Rotation of the sheet in the photo, in degrees. */
  readonly rotationDeg: number;
  /** Perspective: how much narrower the far edge looks (0 is straight down). */
  readonly keystone: number;
  /** How much of the frame the sheet fills (0 to 1). */
  readonly sheetFill: number;
  /** Overall exposure (1 is a well-lit photo). */
  readonly exposure: number;
  /** Strength of the light falling off from one side. */
  readonly lightGradient: number;
  readonly shadow: "none" | "soft" | "hard";
  /** White balance gains for red, green and blue. */
  readonly colourCast: readonly [number, number, number];
  /** Standard deviation of sensor noise, 0 to 1 scale. */
  readonly noise: number;
  readonly crease: boolean;
  readonly jpegQuality: number;
}

const paperColours: Record<PaperKind, Rgb> = {
  white: [0.97, 0.97, 0.96],
  cream: [0.97, 0.94, 0.85],
  lined: [0.97, 0.97, 0.95],
  grey_recycled: [0.88, 0.87, 0.84],
};

/** A blank sheet: paper colour, fibre texture and (for lined paper) ruled lines and a margin. */
export function blankSheet(width: number, height: number, paper: PaperKind, seed: number): Raster {
  const sheet = new Raster(width, height, paperColours[paper]);
  const d = sheet.data;
  const fibre = paper === "grey_recycled" ? 0.05 : 0.02;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const n = (fbm(seed, x / 3, y / 3, 2) - 0.5) * fibre + (valueNoise(seed + 7, x / 40, y / 40) - 0.5) * 0.015;
      const i = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) d[i + c] = (d[i + c] ?? 0) + n;
    }
  }
  if (paper === "lined") {
    const u = Math.min(width, height) / 1000;
    const gap = 34 * u;
    const blue: Rgb = [0.55, 0.7, 0.92];
    for (let ly = gap * 2.5; ly < height; ly += gap) {
      for (let y = Math.floor(ly - u); y <= Math.ceil(ly + u); y++) {
        if (y < 0 || y >= height) continue;
        for (let x = 0; x < width; x++) sheet.blend(y * width + x, blue, 0.6, "multiply");
      }
    }
    const red: Rgb = [0.92, 0.5, 0.55];
    const mx = Math.round(width * 0.12);
    for (let y = 0; y < height; y++) for (let x = mx - 1; x <= mx + 1; x++) sheet.blend(y * width + x, red, 0.6, "multiply");
  }
  return sheet;
}

/** Solve the 8 unknowns of a homography mapping src[i] to dst[i]. */
function homography(src: readonly (readonly [number, number])[], dst: readonly (readonly [number, number])[]): number[] {
  const a: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i] as readonly [number, number];
    const [u, v] = dst[i] as readonly [number, number];
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(a[r]?.[col] ?? 0) > Math.abs(a[pivot]?.[col] ?? 0)) pivot = r;
    const tmp = a[col] as number[];
    a[col] = a[pivot] as number[];
    a[pivot] = tmp;
    const row = a[col] as number[];
    const p = row[col] ?? 1;
    for (let k = col; k < 9; k++) row[k] = (row[k] ?? 0) / p;
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const other = a[r] as number[];
      const f = other[col] ?? 0;
      for (let k = col; k < 9; k++) other[k] = (other[k] ?? 0) - f * (row[k] ?? 0);
    }
  }
  return a.map((row) => row[8] ?? 0);
}

function surfaceColour(surface: Surface, seed: number, x: number, y: number, out: [number, number, number]): void {
  if (surface === "wood") {
    const grain = fbm(seed, x / 400, y / 9, 3);
    const ring = 0.5 + 0.5 * Math.sin(grain * 18);
    const t = 0.35 + 0.4 * ring;
    out[0] = 0.42 + 0.2 * t;
    out[1] = 0.27 + 0.13 * t;
    out[2] = 0.15 + 0.06 * t;
    return;
  }
  const n = fbm(seed, x / 6, y / 6, 2) - 0.5;
  const base: Rgb = surface === "grey_table" ? [0.55, 0.56, 0.57] : surface === "dark_table" ? [0.16, 0.17, 0.2] : [0.86, 0.84, 0.8];
  out[0] = base[0] + n * 0.05;
  out[1] = base[1] + n * 0.05;
  out[2] = base[2] + n * 0.05;
}

function segmentDistance(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}

function smooth(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Photograph a sheet: the frame the phone saw. */
export function photograph(sheet: Raster, capture: Capture, rng: Rng): Raster {
  const fw = capture.frameWidth;
  const fh = capture.frameHeight;
  const sw = sheet.width;
  const sh = sheet.height;
  const scale = capture.sheetFill * Math.min(fw / sw, fh / sh);
  const cx = fw / 2 + rng.range(-0.04, 0.04) * fw;
  const cy = fh / 2 + rng.range(-0.04, 0.04) * fh;
  const hw = (sw * scale) / 2;
  const hh = (sh * scale) / 2;
  const k = capture.keystone;
  // Corners in the sheet's own orientation, the far (top) edge narrower.
  const local: [number, number][] = [
    [-hw * (1 - k), -hh * (1 - k * 0.4)],
    [hw * (1 - k), -hh * (1 - k * 0.4)],
    [hw * (1 + k * 0.25), hh],
    [-hw * (1 + k * 0.25), hh],
  ];
  const a = (capture.rotationDeg * Math.PI) / 180;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const quad = local.map(([x, y]) => [cx + x * ca - y * sa, cy + x * sa + y * ca] as const);
  const corners = [[0, 0], [sw, 0], [sw, sh], [0, sh]] as const;
  const h = homography(quad, corners);
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h as [number, number, number, number, number, number, number, number];

  const surfaceSeed = rng.int(0, 0x7fffffff);
  const lightAngle = rng.range(0, Math.PI * 2);
  const ldx = Math.cos(lightAngle);
  const ldy = Math.sin(lightAngle);
  const diag = Math.hypot(fw, fh);
  // A shadow (the phone, an arm) reaching in from one edge: a capsule from outside the frame inward.
  const edge = rng.int(0, 3);
  const along = rng.range(0.2, 0.8);
  const startX = edge === 0 ? -fw * 0.1 : edge === 1 ? fw * 1.1 : fw * along;
  const startY = edge === 2 ? -fh * 0.1 : edge === 3 ? fh * 1.1 : fh * along;
  const reach = rng.range(0.25, 0.45);
  const endX = startX + (fw / 2 - startX) * reach * 2 + rng.range(-0.1, 0.1) * fw;
  const endY = startY + (fh / 2 - startY) * reach * 2 + rng.range(-0.1, 0.1) * fh;
  const shadowR = Math.min(fw, fh) * rng.range(0.12, 0.2);
  const softness = capture.shadow === "hard" ? 0.06 : 0.6;
  const shadowStrength = capture.shadow === "none" ? 0 : capture.shadow === "hard" ? rng.range(0.4, 0.55) : rng.range(0.15, 0.3);
  const dropX = rng.range(-6, 6) * (fw / 1000);
  const dropY = rng.range(2, 8) * (fw / 1000);
  const dropSigma = 10 * (fw / 1000);

  const out = new Raster(fw, fh);
  const px: [number, number, number] = [0, 0, 0];
  const bg: [number, number, number] = [0, 0, 0];
  const od = out.data;
  const cast = capture.colourCast;
  for (let y = 0; y < fh; y++) {
    for (let x = 0; x < fw; x++) {
      const X = x + 0.5;
      const Y = y + 0.5;
      const wq = h6 * X + h7 * Y + 1;
      const u = (h0 * X + h1 * Y + h2) / wq;
      const v = (h3 * X + h4 * Y + h5) / wq;
      surfaceColour(capture.surface, surfaceSeed, x, y, bg);
      // The sheet's own shadow on the table.
      const sx = X - dropX;
      const sy = Y - dropY;
      const ws = h6 * sx + h7 * sy + 1;
      const su = (h0 * sx + h1 * sy + h2) / ws;
      const sv = (h3 * sx + h4 * sy + h5) / ws;
      const outside = Math.max(0, -su, su - sw, -sv, sv - sh) * scale;
      const drop = 1 - 0.3 * Math.exp(-outside / dropSigma);
      // How far inside the sheet, in frame pixels: an antialiased edge.
      const inside = clamp(Math.min(u, sw - u, v, sh - v) * scale + 0.5, 0, 1);
      if (inside > 0) sheet.sample(u, v, px);
      const i = (y * fw + x) * 3;
      // Uneven light: a gradient across the frame and a vignette.
      const rx = (X - fw / 2) / diag;
      const ry = (Y - fh / 2) / diag;
      let light = capture.exposure * (1 + capture.lightGradient * ((X - fw / 2) * ldx + (Y - fh / 2) * ldy) / (diag / 2)) * (1 - 0.6 * (rx * rx + ry * ry));
      const sd = segmentDistance(X, Y, startX, startY, endX, endY) / shadowR;
      const inShadow = shadowStrength * (1 - smooth(1 - softness, 1 + softness, sd));
      light *= 1 - inShadow;
      for (let c = 0; c < 3; c++) {
        const surf = (bg[c] ?? 0) * drop;
        const val = (px[c] ?? 0) * inside + surf * (1 - inside);
        // Shade is lit by the sky, so it's a little blue.
        const tint = 1 + inShadow * (c === 2 ? 0.12 : c === 0 ? -0.06 : -0.02);
        od[i + c] = val * light * (cast[c] ?? 1) * tint;
      }
    }
  }
  soften(out);
  addNoise(out, capture.noise, rng);
  return out;
}

/** A [1 2 1] blur in both directions: a phone photo is never pin-sharp. */
function soften(r: Raster): void {
  const { width: w, height: h, data: d } = r;
  const tmp = new Float32Array(d.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const l = Math.max(0, x - 1);
      const rr = Math.min(w - 1, x + 1);
      for (let c = 0; c < 3; c++) tmp[(y * w + x) * 3 + c] = ((d[(y * w + l) * 3 + c] ?? 0) + 2 * (d[(y * w + x) * 3 + c] ?? 0) + (d[(y * w + rr) * 3 + c] ?? 0)) / 4;
    }
  }
  for (let y = 0; y < h; y++) {
    const t = Math.max(0, y - 1);
    const b = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) d[(y * w + x) * 3 + c] = ((tmp[(t * w + x) * 3 + c] ?? 0) + 2 * (tmp[(y * w + x) * 3 + c] ?? 0) + (tmp[(b * w + x) * 3 + c] ?? 0)) / 4;
    }
  }
}

function addNoise(r: Raster, sigma: number, rng: Rng): void {
  const d = r.data;
  for (let i = 0; i < r.width * r.height; i++) {
    const luma = rng.gauss() * sigma;
    for (let c = 0; c < 3; c++) d[i * 3 + c] = (d[i * 3 + c] ?? 0) + luma + rng.gauss() * sigma * 0.35;
  }
}

/** A fold across the sheet: one side a little brighter, the other a little darker. */
export function addCrease(sheet: Raster, rng: Rng): void {
  const { width: w, height: h, data: d } = sheet;
  const vertical = rng.chance(0.5);
  const pos = (vertical ? w : h) * rng.range(0.4, 0.6);
  const tilt = rng.range(-0.03, 0.03);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dist = vertical ? x - (pos + tilt * y) : y - (pos + tilt * x);
      const f = 1 + 0.05 * Math.sign(dist) * Math.exp(-Math.abs(dist) / 14) - 0.04 * Math.exp(-Math.abs(dist) / 1.5);
      const i = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) d[i + c] = (d[i + c] ?? 0) * f;
    }
  }
}
