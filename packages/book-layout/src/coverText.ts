import type { Box } from "./box";
import type { CoverGeometry } from "./printSpec";

/**
 * The words on the back cover: the blurb, then the dedication, each only if
 * written, a blank line between (SS-91, SS-97). The print renderer and the
 * cover designer both use this, so the preview matches print. The plan
 * (SS-13 step 2) has a separate dedication page; the dedication goes on the
 * back cover instead, by decision.
 */
export function backCoverText(backBlurb: string, dedication: string): string {
  return [backBlurb, dedication].filter((t) => t.length > 0).join("\n\n");
}

/**
 * Cover typography in inches, for the print renderer and the cover designer
 * alike (SS-91, SS-97): the title is centered at the top of the front's
 * title box, the back text starts at the top of the back's safe area, and
 * the spine title runs top to bottom, centered.
 */
export const COVER_TYPE = {
  title: { fontSizeIn: 0.55, lineHeight: 1.15 },
  backText: { fontSizeIn: 0.2, lineHeight: 1.4 },
  spine: { fontSizeIn: 0.16 },
} as const;

/** Where the title goes on the front: the top half of the front safe area. */
export function coverTitleBox(g: CoverGeometry): Box {
  return { ...g.frontSafeBox, height: g.frontSafeBox.height / 2 };
}
