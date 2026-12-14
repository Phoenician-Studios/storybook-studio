/** A rectangle in inches. The origin is the top-left corner of the bleed edge. */
export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Tolerance for comparing inch values, so float rounding never fails a check. */
const EPSILON = 1e-9;

export function box(x: number, y: number, width: number, height: number): Box {
  return { x, y, width, height };
}

/** Whether `inner` lies entirely inside `outer` (touching edges count as inside). */
export function contains(outer: Box, inner: Box): boolean {
  return (
    inner.x >= outer.x - EPSILON &&
    inner.y >= outer.y - EPSILON &&
    inner.x + inner.width <= outer.x + outer.width + EPSILON &&
    inner.y + inner.height <= outer.y + outer.height + EPSILON
  );
}
