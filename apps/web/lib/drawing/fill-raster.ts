import type { Box } from "@storybook-studio/book-layout";
import { encodeRuns, FILL_PX_PER_IN, floodFill } from "./fill";
import { renderLayer, type DrawingContext } from "./render";
import type { Fill, Layer } from "./types";

type RasterContext = DrawingContext & Pick<CanvasRenderingContext2D, "getImageData">;

/**
 * Fills the area of `layer` around a tapped point (page inches) inside the
 * picture box. Draws the layer's lines, shapes and stickers on a raster at
 * FILL_PX_PER_IN to find the area. Earlier fills are left out, so refilling
 * an area always finds the same outline: each fill grows a pixel under its
 * lines, and counting those pixels again would creep through the outline
 * tap after tap. Returns null if the point is outside the picture or no 2D
 * canvas is available.
 */
export function fillAt(
  layer: Layer,
  box: Box,
  at: { x: number; y: number },
  color: string,
  id: string,
  createContext: (width: number, height: number) => RasterContext | null = browserContext,
): Fill | null {
  const width = Math.round(box.width * FILL_PX_PER_IN);
  const height = Math.round(box.height * FILL_PX_PER_IN);
  const px = Math.floor((at.x - box.x) * FILL_PX_PER_IN);
  const py = Math.floor((at.y - box.y) * FILL_PX_PER_IN);
  if (px < 0 || py < 0 || px >= width || py >= height) return null;
  const ctx = createContext(width, height);
  if (!ctx) return null;
  const boundaries = { ...layer, visible: true, items: layer.items.filter((item) => item.kind !== "fill") };
  renderLayer(ctx, boundaries, { pxPerIn: FILL_PX_PER_IN, origin: { x: box.x, y: box.y } });
  const { data } = ctx.getImageData(0, 0, width, height);
  const mask = floodFill(data, width, height, px, py);
  return { kind: "fill", id, color, mask: { box, width, height, runs: encodeRuns(mask) } };
}

function browserContext(width: number, height: number): RasterContext | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d", { willReadFrequently: true });
}
