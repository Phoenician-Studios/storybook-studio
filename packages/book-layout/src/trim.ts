/**
 * Print products and their trim sizes. Product plan §5. The ids match
 * `printProducts` in packages/db/src/schema/enums.ts.
 */
export const trimIds = ["softcover_8x8", "hardcover_8_5x8_5"] as const;
export type TrimId = (typeof trimIds)[number];

export interface TrimSize {
  readonly widthIn: number;
  readonly heightIn: number;
}

export const trimSizes: Readonly<Record<TrimId, TrimSize>> = {
  softcover_8x8: { widthIn: 8, heightIn: 8 },
  hardcover_8_5x8_5: { widthIn: 8.5, heightIn: 8.5 },
};

/** Bleed on every outside edge. Product plan §5: 0.125 in. */
export const BLEED_IN = 0.125;

/**
 * How far inside the trim edge text and key artwork must stay. On a spread it
 * also keeps text clear of the gutter. Not set by the plans yet: check it
 * against the print vendor's spec once one is chosen (SS-41, SS-44).
 */
export const SAFE_INSET_IN = 0.5;

export function isTrimId(value: unknown): value is TrimId {
  return typeof value === "string" && (trimIds as readonly string[]).includes(value);
}
