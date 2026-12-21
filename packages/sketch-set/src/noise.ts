/**
 * Seeded value noise, used for paper grain, crayon texture, the wobble of a
 * hand-drawn line and uneven light. Lattice values come from an integer hash,
 * so the noise depends only on the seed.
 */

function lattice(seed: number, x: number, y: number): number {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ seed;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function fade(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Value noise in [0, 1) at (x, y), smooth at the scale of one lattice cell. */
export function valueNoise(seed: number, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = fade(x - x0);
  const ty = fade(y - y0);
  const a = lattice(seed, x0, y0);
  const b = lattice(seed, x0 + 1, y0);
  const c = lattice(seed, x0, y0 + 1);
  const d = lattice(seed, x0 + 1, y0 + 1);
  const top = a + (b - a) * tx;
  const bottom = c + (d - c) * tx;
  return top + (bottom - top) * ty;
}

/** Fractal noise: `octaves` layers of value noise, each half the size. In [0, 1). */
export function fbm(seed: number, x: number, y: number, octaves: number): number {
  let sum = 0;
  let amp = 1;
  let total = 0;
  let f = 1;
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise(seed + o * 1013, x * f, y * f) * amp;
    total += amp;
    amp *= 0.5;
    f *= 2;
  }
  return sum / total;
}

/** One-dimensional smooth noise in [-1, 1], for the wobble along a stroke. */
export function noise1d(seed: number, t: number): number {
  return valueNoise(seed, t, 0.5) * 2 - 1;
}

/**
 * A grain map: fine fractal noise for every pixel of a canvas, in [0, 1).
 * `cell` is the size of the coarsest feature in pixels.
 */
export function grainMap(seed: number, width: number, height: number, cell: number): Float32Array {
  const out = new Float32Array(width * height);
  const inv = 1 / cell;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      out[y * width + x] = fbm(seed, x * inv, y * inv, 3);
    }
  }
  return out;
}
