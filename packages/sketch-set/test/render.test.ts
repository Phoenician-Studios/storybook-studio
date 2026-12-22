import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import path from "node:path";
import jpeg from "jpeg-js";
import { describe, expect, it } from "vitest";
import { type CatalogItem, type Manifest, SET_SEED, buildCatalog, renderItem } from "../src/index.js";
import { Rng, itemSeed } from "../src/rng.js";

const catalog = buildCatalog();
const manifest = JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "manifest.json"), "utf8")) as Manifest;
const byId = (id: string): CatalogItem => {
  const item = catalog.find((i) => i.id === id);
  if (!item) throw new Error(`no item ${id}`);
  return item;
};

// One of each kind of path through the generator: a clean screen drawing, a
// heavy-colour one, a near-empty one, a paper photo with a steep angle, one
// with a hard shadow and one on lined paper, and an action theme in each medium.
const sample = ["screen-01", "screen-09", "screen-30", "paper-03", "paper-15", "paper-20", "screen-36", "paper-33"];

describe("rendering", () => {
  it("is deterministic: the same item gives the same pixels and the same file, matching manifest.json", { timeout: 120_000 }, () => {
    for (const id of sample) {
      const a = renderItem(byId(id));
      const b = renderItem(byId(id));
      expect(a.pixelSha256, id).toBe(b.pixelSha256);
      expect(a.bytes.equals(b.bytes), id).toBe(true);
      expect(a.pixelSha256, `${id} differs from manifest.json: run npm run sketch-set:generate`).toBe(manifest.items.find((e) => e.id === id)?.pixelSha256);
    }
  });

  it("gives a different picture for a different seed", { timeout: 60_000 }, () => {
    const item = byId("screen-01");
    const other = renderItem({ ...item, seed: itemSeed(SET_SEED + 1, item.id) });
    expect(other.pixelSha256).not.toBe(renderItem(item).pixelSha256);
  });

  it("writes a PNG with only IHDR, IDAT and IEND, holding exactly the rendered pixels", { timeout: 60_000 }, () => {
    const r = renderItem(byId("screen-30"));
    const png = r.bytes;
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const types: string[] = [];
    const idat: Buffer[] = [];
    for (let o = 8; o < png.length; ) {
      const len = png.readUInt32BE(o);
      const type = png.toString("ascii", o + 4, o + 8);
      types.push(type);
      if (type === "IDAT") idat.push(png.subarray(o + 8, o + 8 + len));
      o += 12 + len;
    }
    expect(types).toEqual(["IHDR", "IDAT", "IEND"]);
    expect(png.readUInt32BE(16)).toBe(r.width);
    expect(png.readUInt32BE(20)).toBe(r.height);
    // Undo the Paeth filter and compare with the pixels.
    const raw = inflateSync(Buffer.concat(idat));
    const stride = r.width * 3;
    const prev = new Uint8Array(stride);
    const row = new Uint8Array(stride);
    for (let y = 0; y < r.height; y++) {
      const o = y * (stride + 1);
      expect(raw[o]).toBe(4);
      for (let i = 0; i < stride; i++) {
        const a = i >= 3 ? (row[i - 3] ?? 0) : 0;
        const b = prev[i] ?? 0;
        const c = i >= 3 ? (prev[i - 3] ?? 0) : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        row[i] = ((raw[o + 1 + i] ?? 0) + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      for (let x = 0; x < r.width; x++) {
        for (let ch = 0; ch < 3; ch++) {
          if (row[x * 3 + ch] !== r.pixels[(y * r.width + x) * 4 + ch]) throw new Error(`pixel ${x},${y} differs`);
        }
      }
      prev.set(row);
    }
  });

  it("writes a JPEG that decodes to the photo's size and carries no EXIF block", { timeout: 60_000 }, () => {
    const r = renderItem(byId("paper-20"));
    const decoded = jpeg.decode(r.bytes, { useTArray: true });
    expect([decoded.width, decoded.height]).toEqual([r.width, r.height]);
    // No APP1 (EXIF or XMP) marker anywhere before the image data.
    const sos = r.bytes.indexOf(Buffer.from([0xff, 0xda]));
    expect(r.bytes.subarray(0, sos).indexOf(Buffer.from([0xff, 0xe1]))).toBe(-1);
    // JPEG is lossy, but the photo should be close to what was rendered.
    let diff = 0;
    for (let i = 0; i < r.pixels.length; i += 4) diff += Math.abs((decoded.data[i] ?? 0) - (r.pixels[i] ?? 0));
    expect(diff / (r.pixels.length / 4)).toBeLessThan(12);
  });

  it("makes a paper photo a different size from the sheet, with the table showing round it", { timeout: 60_000 }, () => {
    const r = renderItem(byId("paper-03"));
    expect([r.width, r.height].sort()).toEqual([1200, 1600]);
    expect(r.capture?.rotationDeg ?? 0).not.toBe(0);
  });
});

describe("the random stream", () => {
  it("repeats for a seed and differs between seeds", () => {
    const a = new Rng(42);
    const b = new Rng(42);
    const c = new Rng(43);
    const sa = Array.from({ length: 50 }, () => a.next());
    expect(Array.from({ length: 50 }, () => b.next())).toEqual(sa);
    expect(Array.from({ length: 50 }, () => c.next())).not.toEqual(sa);
    expect(sa.every((v) => v >= 0 && v < 1)).toBe(true);
  });

  it("gives forks streams independent of later draws on the parent", () => {
    const a = new Rng(7);
    const b = new Rng(7);
    const fa = a.fork("photo");
    b.next();
    expect(fa.next()).toBe(new Rng(7).fork("photo").next());
    expect(b.fork("photo").next()).not.toBe(fa.next());
  });
});
