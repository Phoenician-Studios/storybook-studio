// A small PNG reader and writer for the paper-drawing clean-up (SS-74), so
// the Worker can work on pixels: Cloudflare Images decodes the photo and
// hands back a PNG, and our de-skew runs on its RGBA pixels. Uses the
// runtime's (De)CompressionStream ("deflate" is the zlib format PNG uses),
// on Workers and in Node alike. 8-bit, non-interlaced PNGs only (what
// Cloudflare Images writes); anything else is refused. The writer emits only
// IHDR, IDAT and IEND: no metadata of any kind.

/** RGBA pixels, row by row, 4 bytes each. */
export interface Rgba {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/** Largest picture we work on, in pixels (about 24 MP), so memory stays bounded. */
export const maxPixels = 6000 * 4000;

export class PngError extends Error {
  constructor(readonly reason: string) {
    super("png_unreadable");
    this.name = "PngError";
  }
}

const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const body = new Blob([copy]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(body).arrayBuffer());
}

function u32(b: Uint8Array, at: number): number {
  return (((b[at] ?? 0) << 24) | ((b[at + 1] ?? 0) << 16) | ((b[at + 2] ?? 0) << 8) | (b[at + 3] ?? 0)) >>> 0;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Channels per pixel for each colour type: grey, RGB, palette, grey+alpha, RGBA. */
const channelsOf: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export async function decodePng(bytes: Uint8Array): Promise<Rgba> {
  if (bytes.length < 8 || signature.some((v, i) => bytes[i] !== v)) throw new PngError("signature");
  let at = 8;
  let width = 0;
  let height = 0;
  let colorType = -1;
  let palette: Uint8Array | null = null;
  let transparency: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  while (at + 12 <= bytes.length) {
    const length = u32(bytes, at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (body.length !== length) throw new PngError("chunk");
    if (type === "IHDR") {
      width = u32(body, 0);
      height = u32(body, 4);
      const depth = body[8];
      colorType = body[9] ?? -1;
      const interlace = body[12];
      if (depth !== 8 || interlace !== 0 || channelsOf[colorType] === undefined) throw new PngError("format");
      if (width === 0 || height === 0 || width * height > maxPixels) throw new PngError("size");
    } else if (type === "PLTE") palette = body;
    else if (type === "tRNS") transparency = body;
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    at += 12 + length;
  }
  if (colorType < 0 || idat.length === 0) throw new PngError("missing");
  const channels = channelsOf[colorType] ?? 4;
  const joined = new Uint8Array(idat.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const c of idat) {
    joined.set(c, offset);
    offset += c.length;
  }
  const raw = await pipe(joined, new DecompressionStream("deflate"));
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) throw new PngError("short");

  // Undo the per-row filters in place.
  const rows = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[src + x] ?? 0;
      const left = x >= channels ? (rows[dst + x - channels] ?? 0) : 0;
      const up = y > 0 ? (rows[dst - stride + x] ?? 0) : 0;
      const upLeft = y > 0 && x >= channels ? (rows[dst - stride + x - channels] ?? 0) : 0;
      let out: number;
      if (filter === 0) out = v;
      else if (filter === 1) out = v + left;
      else if (filter === 2) out = v + up;
      else if (filter === 3) out = v + ((left + up) >> 1);
      else if (filter === 4) out = v + paeth(left, up, upLeft);
      else throw new PngError("filter");
      rows[dst + x] = out & 0xff;
    }
  }

  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, p = 0; i < width * height; i++, p += channels) {
    const o = i * 4;
    if (colorType === 6) {
      data[o] = rows[p] ?? 0;
      data[o + 1] = rows[p + 1] ?? 0;
      data[o + 2] = rows[p + 2] ?? 0;
      data[o + 3] = rows[p + 3] ?? 0;
    } else if (colorType === 2) {
      data[o] = rows[p] ?? 0;
      data[o + 1] = rows[p + 1] ?? 0;
      data[o + 2] = rows[p + 2] ?? 0;
      data[o + 3] = 255;
    } else if (colorType === 0 || colorType === 4) {
      const g = rows[p] ?? 0;
      data[o] = g;
      data[o + 1] = g;
      data[o + 2] = g;
      data[o + 3] = colorType === 4 ? (rows[p + 1] ?? 0) : 255;
    } else {
      const index = rows[p] ?? 0;
      if (!palette || index * 3 + 2 >= palette.length) throw new PngError("palette");
      data[o] = palette[index * 3] ?? 0;
      data[o + 1] = palette[index * 3 + 1] ?? 0;
      data[o + 2] = palette[index * 3 + 2] ?? 0;
      data[o + 3] = transparency && index < transparency.length ? (transparency[index] ?? 255) : 255;
    }
  }
  return { width, height, data };
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) c = (crcTable[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
  return out;
}

/** An RGB PNG (alpha dropped onto white) with only IHDR, IDAT and IEND. */
export async function encodePng(image: Rgba): Promise<Uint8Array> {
  const { width, height, data } = image;
  const stride = width * 3;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const a = (data[i + 3] ?? 255) / 255;
      const o = row + 1 + x * 3;
      raw[o] = Math.round((data[i] ?? 0) * a + 255 * (1 - a));
      raw[o + 1] = Math.round((data[i + 1] ?? 0) * a + 255 * (1 - a));
      raw[o + 2] = Math.round((data[i + 2] ?? 0) * a + 255 * (1 - a));
    }
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = 2;
  const compressed = await pipe(raw, new CompressionStream("deflate"));
  const parts = [new Uint8Array(signature), chunk("IHDR", header), chunk("IDAT", compressed), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
