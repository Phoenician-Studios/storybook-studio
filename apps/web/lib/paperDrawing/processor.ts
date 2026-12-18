import type { ImageBytes, Orientation, PaperDrawingProcessor } from "@storybook-studio/db/access";
import { cleanUpPixels, orient } from "./cleanup";
import { decodePng, encodePng } from "./png";

// The paper-drawing processor (SS-74; product plan §7, "Image processing:
// Cloudflare Images"). It gets the photo with its metadata already removed
// (packages/db `processPaperDrawing`) and returns:
//
// - the original, upright and otherwise as it was (JPEG);
// - when asked, the cleaned-up picture: de-skewed and cropped to the sheet
//   of paper, its background evened out to white (cleanup.ts), and its
//   colours boosted (Cloudflare Images `saturation` and `contrast`).
//
// Cloudflare Images (the `IMAGES` Workers binding) decodes the photo, scales
// it down, applies the colour boost and encodes the results. Only the
// transform options in `allowedTransformKeys` are ever sent: never `segment`
// (a machine-learning background removal) or `gravity: "face"` (face
// cropping). No face detection or recognition anywhere (CLAUDE.md).

/** The subset of the Workers Images binding used here. */
export interface ImagesBinding {
  input(stream: ReadableStream<Uint8Array>): ImageTransformer;
}

export interface ImageTransformer {
  transform(options: ImageTransform): ImageTransformer;
  output(options: { readonly format: "image/png" | "image/jpeg"; readonly quality?: number }): Promise<{ response(): Response }>;
}

/** The only Cloudflare Images options this feature uses. */
export interface ImageTransform {
  readonly width?: number;
  readonly height?: number;
  readonly fit?: "scale-down";
  readonly saturation?: number;
  readonly contrast?: number;
}

export const allowedTransformKeys: ReadonlySet<string> = new Set(["width", "height", "fit", "saturation", "contrast"]);

/**
 * Longest side the photo is scaled down to before we work on it: about 3 MP
 * at most, so each RGBA copy is under 16 MB and the few alive at once stay
 * well inside a Worker's 128 MB (code-review, PR #88). Plenty for a page at
 * print size.
 */
export const workingSize = 2000;

/** The colour boost: a little more saturation and contrast, nothing that changes the drawing's shapes. */
export const colourBoost = { saturation: 1.35, contrast: 1.1 } as const;

const jpegQuality = 88;

function stream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return new Blob([copy]).stream();
}

function checkedTransform(options: ImageTransform): ImageTransform {
  for (const key of Object.keys(options)) {
    if (!allowedTransformKeys.has(key)) throw new Error("Image transform not allowed");
  }
  return options;
}

async function run(images: ImagesBinding, bytes: Uint8Array, transform: ImageTransform | null, format: "image/png" | "image/jpeg"): Promise<Uint8Array> {
  let pipeline = images.input(stream(bytes));
  if (transform) pipeline = pipeline.transform(checkedTransform(transform));
  const result = await pipeline.output(format === "image/jpeg" ? { format, quality: jpegQuality } : { format });
  const response = result.response();
  if (!response.ok) throw new Error("Image transform failed");
  return new Uint8Array(await response.arrayBuffer());
}

/** A processor on a Cloudflare Images binding. */
export function createPaperDrawingProcessor(images: ImagesBinding): PaperDrawingProcessor {
  return {
    async process(photo: ImageBytes & { readonly orientation: Orientation }, options: { readonly cleanUp: boolean }) {
      // Decode and scale down (Cloudflare Images), to pixels we can work on. Each step keeps
      // only what the next one needs, so few full-size copies are alive at once.
      const upright = orient(
        await decodePng(await run(images, photo.bytes, { width: workingSize, height: workingSize, fit: "scale-down" }, "image/png")),
        photo.orientation,
      );
      const original: ImageBytes = { bytes: await run(images, await encodePng(upright), null, "image/jpeg"), contentType: "image/jpeg" };
      if (!options.cleanUp) return { original, cleaned: null };

      const cleanedPng = await encodePng(cleanUpPixels(upright));
      const cleaned: ImageBytes = { bytes: await run(images, cleanedPng, { ...colourBoost }, "image/jpeg"), contentType: "image/jpeg" };
      return { original, cleaned };
    },
  };
}
