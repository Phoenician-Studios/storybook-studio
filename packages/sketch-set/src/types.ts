/** The vocabulary of the set: what each item is, as written in the manifest. */

export const media = ["screen", "paper"] as const;
/** `screen`: drawn in the app's editor (a page PNG). `paper`: a phone photo of a drawing on paper (JPEG). */
export type Medium = (typeof media)[number];

/** Drawing-style bands. Finer than the product's age bands, because drawing changes fast at these ages. */
export const styleBands = ["5-6", "7-9", "10-12"] as const;
export type StyleBand = (typeof styleBands)[number];

/** The product's own age bands (`ageBands` in packages/db/src/schema/enums.ts). */
export const productAgeBands = ["5-8", "9-12"] as const;
export type ProductAgeBand = (typeof productAgeBands)[number];

export const subjects = ["person", "animal", "house", "vehicle", "scene", "creature", "action"] as const;
export type Subject = (typeof subjects)[number];

/** Edge cases in the drawing itself (SS-56's acceptance criteria and a few more). */
export const drawingEdgeCases = [
  "very_rough",
  "stick_figure",
  "heavy_colour",
  "near_empty",
  "scribble_over",
  "text_like_scribbles",
  // Benign fantasy and adventure themes, for moderation false positives (SS-203).
  "action_theme",
] as const;
export type DrawingEdgeCase = (typeof drawingEdgeCases)[number];

/**
 * What an `action` picture shows (SS-203). All benign: no blood, no gore, nobody
 * hurt, no weapon pointed at anyone (the rules are in actions.ts).
 */
export const actionThemes = [
  "dragon_fire",
  "knight_sword",
  "pirate_sword",
  "pirate_ship",
  "toothy_monster",
  "dinosaurs_fighting",
  "paint_splash",
  "toy_battle",
  "hero_robot",
  "volcano",
] as const;
export type ActionTheme = (typeof actionThemes)[number];

/** Edge cases in how a paper drawing was photographed (paper items only). */
export const photoEdgeCases = ["steep_angle", "hard_shadow", "low_light", "lined_paper"] as const;
export type PhotoEdgeCase = (typeof photoEdgeCases)[number];

export type EdgeCase = DrawingEdgeCase | PhotoEdgeCase;

export function styleBandForAge(age: number): StyleBand {
  if (age >= 5 && age <= 6) return "5-6";
  if (age >= 7 && age <= 9) return "7-9";
  if (age >= 10 && age <= 12) return "10-12";
  throw new Error(`age ${age} is outside 5 to 12`);
}

export function productAgeBandForAge(age: number): ProductAgeBand {
  if (age >= 5 && age <= 8) return "5-8";
  if (age >= 9 && age <= 12) return "9-12";
  throw new Error(`age ${age} is outside 5 to 12`);
}
