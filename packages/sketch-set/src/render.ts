/**
 * One item, start to finish: a drawing on a screen canvas, or a drawing on a
 * sheet of paper that is then "photographed". Each stage has its own random
 * stream (forked from the item seed), so changing the photo step doesn't
 * change the drawing.
 */
import { createHash } from "node:crypto";
import type { CatalogItem } from "./catalog.js";
import { type PictureDetails, drawPicture } from "./compose.js";
import { encodeJpeg, encodePng } from "./encode.js";
import { grainMap } from "./noise.js";
import { Pen } from "./pen.js";
import { type Capture, type PaperKind, type Surface, addCrease, blankSheet, photograph, surfaces } from "./photo.js";
import { Raster } from "./raster.js";
import { Rng } from "./rng.js";
import { kitFor, styleFor } from "./style.js";

/** A screen drawing: the editor's square page, scaled down from 300 DPI (2,475 px) for evaluation. */
export const SCREEN_SIZE = 1024;
/** A US Letter sheet at about 130 px per inch, before it is photographed. */
export const SHEET_SIZE = { short: 1100, long: 1424 } as const;
/** The photo, as a phone would hand it over after downscaling (the app's processor works at up to 2,000 px). */
export const PHOTO_SIZE = { short: 1200, long: 1600 } as const;

export interface Rendered {
  readonly item: CatalogItem;
  readonly fileName: string;
  readonly format: "png" | "jpeg";
  readonly width: number;
  readonly height: number;
  readonly details: PictureDetails;
  readonly kit: { readonly outline: string; readonly fill: string };
  readonly capture: Capture | null;
  /** SHA-256 of the 8-bit RGBA pixels before encoding: the determinism check. */
  readonly pixelSha256: string;
  readonly pixels: Uint8Array;
  readonly bytes: Buffer;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function captureFor(item: CatalogItem, landscape: boolean, rng: Rng): Capture {
  const has = (e: string) => (item.photoEdgeCases as readonly string[]).includes(e);
  const steep = has("steep_angle");
  const low = has("low_light");
  const paper: PaperKind = has("lined_paper") ? "lined" : rng.pick<PaperKind>(["white", "white", "cream", "grey_recycled"]);
  const casts: readonly (readonly [number, number, number])[] = [
    [1, 1, 1],
    [1.06, 1, 0.86],
    [0.94, 0.99, 1.08],
    [0.97, 1.03, 0.92],
  ];
  const cast = rng.pick(casts);
  const sign = rng.chance(0.5) ? 1 : -1;
  return {
    frameWidth: landscape ? PHOTO_SIZE.long : PHOTO_SIZE.short,
    frameHeight: landscape ? PHOTO_SIZE.short : PHOTO_SIZE.long,
    paper,
    surface: rng.pick<Surface>(surfaces),
    rotationDeg: round(steep ? sign * rng.range(12, 20) : Math.max(-7, Math.min(7, rng.gauss() * 3)), 2),
    keystone: round(steep ? rng.range(0.12, 0.2) : rng.range(0, 0.07), 3),
    sheetFill: round(steep ? rng.range(0.7, 0.8) : rng.range(0.76, 0.93), 3),
    exposure: round(low ? rng.range(0.5, 0.65) : rng.range(0.92, 1.08), 3),
    lightGradient: round(rng.range(0.05, low ? 0.35 : 0.22), 3),
    shadow: has("hard_shadow") ? "hard" : rng.pick<"none" | "soft">(["none", "none", "soft"]),
    colourCast: [round(cast[0] * rng.range(0.98, 1.02), 3), round(cast[1], 3), round(cast[2] * rng.range(0.98, 1.02), 3)],
    noise: round(low ? rng.range(0.03, 0.045) : rng.range(0.008, 0.02), 4),
    crease: rng.chance(0.2),
    jpegQuality: low ? rng.int(60, 72) : rng.int(68, 90),
  };
}

function round(v: number, places: number): number {
  const f = 10 ** places;
  return Math.round(v * f) / f;
}

export function renderItem(item: CatalogItem): Rendered {
  const root = new Rng(item.seed);
  const drawRng = root.fork("drawing");
  const style = styleFor(item.styleBand, item.drawingEdgeCases);
  const kit = kitFor(item.medium, item.styleBand, root.fork("kit").int(0, 2));
  const spec = { subject: item.subject, actionTheme: item.actionTheme, edgeCases: item.drawingEdgeCases };

  if (item.medium === "screen") {
    const canvas = new Raster(SCREEN_SIZE, SCREEN_SIZE);
    const grain = grainMap(root.fork("grain").int(0, 0x7fffffff), SCREEN_SIZE, SCREEN_SIZE, 2.5);
    const details = drawPicture(new Pen(canvas, grain, style, kit, drawRng), spec);
    const pixels = canvas.toRgba();
    return {
      item,
      fileName: `${item.id}.png`,
      format: "png",
      width: SCREEN_SIZE,
      height: SCREEN_SIZE,
      details,
      kit: { outline: kit.outline.name, fill: kit.fill.name },
      capture: null,
      pixelSha256: sha256(pixels),
      pixels,
      bytes: encodePng(pixels, SCREEN_SIZE, SCREEN_SIZE),
    };
  }

  const landscape = root.fork("orientation").chance(item.styleBand === "5-6" ? 0.6 : 0.45);
  const capture = captureFor(item, landscape, root.fork("capture"));
  const sw = landscape ? SHEET_SIZE.long : SHEET_SIZE.short;
  const sh = landscape ? SHEET_SIZE.short : SHEET_SIZE.long;
  const paperSeed = root.fork("paper").int(0, 0x7fffffff);
  const sheet = blankSheet(sw, sh, capture.paper, paperSeed);
  // The paper's tooth: where crayon catches.
  const grain = grainMap(paperSeed + 1, sw, sh, 2.2);
  const details = drawPicture(new Pen(sheet, grain, style, kit, drawRng), spec);
  const photoRng = root.fork("photo");
  if (capture.crease) addCrease(sheet, photoRng);
  const photo = photograph(sheet, capture, photoRng);
  const pixels = photo.toRgba();
  return {
    item,
    fileName: `${item.id}.jpg`,
    format: "jpeg",
    width: photo.width,
    height: photo.height,
    details,
    kit: { outline: kit.outline.name, fill: kit.fill.name },
    capture,
    pixelSha256: sha256(pixels),
    pixels,
    bytes: encodeJpeg(pixels, photo.width, photo.height, capture.jpegQuality),
  };
}
