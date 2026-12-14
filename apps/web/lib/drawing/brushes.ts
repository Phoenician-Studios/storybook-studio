import type { BrushTool, Point } from "./types";

/** Base widths in inches, sized for a child's finger on a tablet. */
export const brushWidths: Readonly<Record<BrushTool, number>> = {
  crayon: 0.09,
  marker: 0.07,
  paint: 0.16,
  eraser: 0.25,
};

/** Pressure for devices that don't report it (mouse, most fingers). */
export const DEFAULT_PRESSURE = 0.5;

/**
 * Pressure from a pointer event. Only pens report real pressure: a mouse
 * reports 0.5 while pressed and 0 otherwise, and many touchscreens report 0
 * or 1, so those get the default.
 */
export function pressureFrom(event: { pointerType: string; pressure: number }): number {
  if (event.pointerType !== "pen") return DEFAULT_PRESSURE;
  return Math.min(1, Math.max(0.05, event.pressure));
}

/** Width at a point: from half to one and a half times the base width. */
export function widthAt(baseWidth: number, point: Point): number {
  return baseWidth * (0.5 + point.pressure);
}

/** A seeded random generator, so a stroke's texture is the same every time it's drawn. */
export function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
