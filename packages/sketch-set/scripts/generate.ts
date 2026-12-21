/**
 * Generate the set, or check it.
 *
 *   npm run sketch-set:generate                 writes out/ (pictures, manifest, contact sheet) and manifest.json
 *   npm run sketch-set:generate -- --out <dir>  writes the pictures somewhere else
 *   npm run sketch-set:verify                   re-renders everything and fails if any picture differs from manifest.json
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Manifest, type Rendered, buildCatalog, buildManifest, manifestEntry, renderItem } from "../src/index.js";
import { encodeJpeg } from "../src/encode.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, "..");
const committedManifest = path.join(pkg, "manifest.json");

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** A grid of thumbnails, for a quick look at the whole set. */
function contactSheet(rendered: readonly Rendered[], tile: number, cols: number): Buffer {
  const rows = Math.ceil(rendered.length / cols);
  const w = cols * tile;
  const h = rows * tile;
  const out = new Uint8Array(w * h * 4).fill(255);
  rendered.forEach((r, n) => {
    const scale = Math.max(r.width, r.height) / (tile - 8);
    const tw = Math.floor(r.width / scale);
    const th = Math.floor(r.height / scale);
    const ox = (n % cols) * tile + Math.floor((tile - tw) / 2);
    const oy = Math.floor(n / cols) * tile + Math.floor((tile - th) / 2);
    for (let y = 0; y < th; y++) {
      for (let x = 0; x < tw; x++) {
        const acc = [0, 0, 0];
        let count = 0;
        const sx0 = Math.floor(x * scale);
        const sy0 = Math.floor(y * scale);
        for (let sy = sy0; sy < Math.min(r.height, Math.floor((y + 1) * scale)); sy++) {
          for (let sx = sx0; sx < Math.min(r.width, Math.floor((x + 1) * scale)); sx++) {
            const i = (sy * r.width + sx) * 4;
            acc[0] = (acc[0] ?? 0) + (r.pixels[i] ?? 0);
            acc[1] = (acc[1] ?? 0) + (r.pixels[i + 1] ?? 0);
            acc[2] = (acc[2] ?? 0) + (r.pixels[i + 2] ?? 0);
            count++;
          }
        }
        const o = ((oy + y) * w + ox + x) * 4;
        for (let c = 0; c < 3; c++) out[o + c] = Math.round((acc[c] ?? 0) / Math.max(1, count));
      }
    }
  });
  return encodeJpeg(out, w, h, 82);
}

function main(): void {
  const verify = process.argv.includes("--verify");
  const outDir = path.resolve(arg("--out") ?? path.join(pkg, "out"));
  const catalog = buildCatalog();
  const rendered: Rendered[] = [];
  let bytes = 0;
  if (!verify) mkdirSync(outDir, { recursive: true });
  for (const item of catalog) {
    const r = renderItem(item);
    rendered.push(r);
    bytes += r.bytes.length;
    if (!verify) writeFileSync(path.join(outDir, r.fileName), r.bytes);
    process.stdout.write(`${r.fileName} ${(r.bytes.length / 1024).toFixed(0)} KB\n`);
  }
  const manifest = buildManifest(rendered.map(manifestEntry));
  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  if (verify) {
    const committed = JSON.parse(readFileSync(committedManifest, "utf8")) as Manifest;
    const want = new Map(committed.items.map((e) => [e.id, e.pixelSha256]));
    const bad = manifest.items.filter((e) => want.get(e.id) !== e.pixelSha256).map((e) => e.id);
    const sameText = readFileSync(committedManifest, "utf8") === json;
    if (bad.length > 0 || !sameText || committed.items.length !== manifest.items.length) {
      console.error(`sketch-set: ${bad.length} picture(s) differ from manifest.json${bad.length ? `: ${bad.join(", ")}` : ""}${sameText ? "" : " (manifest text differs)"}`);
      process.exit(1);
    }
    console.log(`sketch-set: all ${manifest.count} pictures match manifest.json`);
    return;
  }
  writeFileSync(path.join(outDir, "manifest.json"), json);
  writeFileSync(committedManifest, json);
  writeFileSync(path.join(outDir, "contact-sheet.jpg"), contactSheet(rendered, 220, 10));
  console.log(`sketch-set: ${manifest.count} pictures, ${(bytes / 1024 / 1024).toFixed(1)} MB, in ${path.relative(process.cwd(), outDir) || "."}`);
}

main();
