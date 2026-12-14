import { BLEED_IN, box, pageGeometry, type Box, type LayoutId, type PageGeometry, type TrimId } from "@storybook-studio/book-layout";

/**
 * Which part of a page's geometry one printed page shows (SS-94), all in
 * inches from the bleed edge, as in packages/book-layout:
 * - `trim`: where this printed page is cut (one half of a spread);
 * - `safe`: its safe area;
 * - `view`: what the flipbook shows. Normally the trim; in preflight mode
 *   also the bleed on the outside edges (not on the binding side).
 */
export interface PageFrame {
  readonly geometry: PageGeometry;
  readonly trim: Box;
  readonly safe: Box;
  readonly view: Box;
}

export function pageFrame(input: {
  readonly trim: TrimId;
  readonly layout: LayoutId;
  readonly part: "whole" | "left" | "right";
  /** Where the page sits in the open book. The binding is on the other side. */
  readonly side: "left" | "right";
  readonly preflight: boolean;
}): PageFrame {
  const geometry = pageGeometry(input.trim, input.layout);
  const index = input.part === "right" ? 1 : 0;
  const safe = geometry.safeBoxes[index] ?? geometry.safeBoxes[0];
  if (!safe) throw new Error("Every layout has a safe area");
  const pageWidth = geometry.trimBox.width / geometry.pageCount;
  const trim = box(geometry.trimBox.x + index * pageWidth, geometry.trimBox.y, pageWidth, geometry.trimBox.height);
  if (!input.preflight) return { geometry, trim, safe, view: trim };
  const outerLeft = input.side === "left" ? BLEED_IN : 0;
  const outerRight = input.side === "right" ? BLEED_IN : 0;
  const view = box(trim.x - outerLeft, trim.y - BLEED_IN, trim.width + outerLeft + outerRight, trim.height + 2 * BLEED_IN);
  return { geometry, trim, safe, view };
}

/** A box in CSS pixels, relative to the frame's view. */
export function boxInView(b: Box, view: Box, pxPerIn: number): { left: number; top: number; width: number; height: number } {
  return { left: (b.x - view.x) * pxPerIn, top: (b.y - view.y) * pxPerIn, width: b.width * pxPerIn, height: b.height * pxPerIn };
}
