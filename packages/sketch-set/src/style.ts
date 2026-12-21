/**
 * How a child of a given age draws, as numbers: line weight, how much a line
 * wobbles, whether shapes close, how carefully they colour in, how much
 * detail and shading. Edge cases push these further.
 */
import type { Wobble } from "./geometry.js";
import type { BlendMode, Rgb } from "./raster.js";
import type { DrawingEdgeCase, Medium, StyleBand } from "./types.js";

export interface Brush {
  readonly name: string;
  /** Opacity of one stroke. */
  readonly opacity: number;
  /** Crayon-like texture: paint lands only where the grain is above `low`, fully above `high`. Null for smooth paint. */
  readonly grain: readonly [number, number] | null;
  readonly blend: BlendMode;
  /** Thinner at the ends, like a pencil or crayon lifted off the paper. */
  readonly taper: boolean;
}

/** Brushes in a drawing app: paint covers what is under it. */
export const screenBrushes = {
  pen: { name: "pen", opacity: 1, grain: null, blend: "over", taper: false },
  marker: { name: "marker", opacity: 0.88, grain: null, blend: "over", taper: false },
  crayon: { name: "crayon", opacity: 0.95, grain: [0.3, 0.52], blend: "over", taper: false },
  bucket: { name: "bucket", opacity: 1, grain: null, blend: "over", taper: false },
} as const satisfies Record<string, Brush>;

/** Real media on paper: paint darkens what is under it. */
export const paperBrushes = {
  crayon: { name: "crayon", opacity: 0.92, grain: [0.36, 0.6], blend: "multiply", taper: true },
  marker: { name: "marker", opacity: 0.82, grain: null, blend: "multiply", taper: false },
  felt: { name: "felt-tip", opacity: 0.9, grain: [0.1, 0.25], blend: "multiply", taper: false },
  pencil: { name: "pencil", opacity: 0.85, grain: [0.3, 0.52], blend: "multiply", taper: true },
} as const satisfies Record<string, Brush>;

/** Bright crayon-box colours. */
export const palette = {
  black: [0.1, 0.1, 0.12],
  graphite: [0.36, 0.36, 0.38],
  red: [0.88, 0.16, 0.14],
  orange: [0.97, 0.52, 0.1],
  yellow: [0.99, 0.85, 0.12],
  green: [0.2, 0.66, 0.22],
  grass: [0.38, 0.78, 0.2],
  darkGreen: [0.1, 0.42, 0.16],
  sky: [0.42, 0.72, 0.96],
  blue: [0.13, 0.33, 0.85],
  purple: [0.52, 0.24, 0.72],
  pink: [0.98, 0.5, 0.7],
  brown: [0.5, 0.3, 0.14],
  tan: [0.92, 0.74, 0.52],
  grey: [0.55, 0.56, 0.58],
} as const satisfies Record<string, Rgb>;
export type ColourName = keyof typeof palette;

/** Bright colours a child picks for "any colour" parts (a car, a shirt, a monster). */
export const funColours: readonly ColourName[] = ["red", "orange", "yellow", "green", "blue", "purple", "pink", "sky"];

export interface AgeStyle {
  readonly band: StyleBand;
  /** Outline width, in pixels per 1,000 px of canvas. */
  readonly lineWidth: number;
  /** Wobble, in pixels per 1,000 px of canvas. */
  readonly wobble: Wobble;
  /** How far a closed shape misses closing (plus or minus), in pixels per 1,000. */
  readonly closureGap: number;
  /** Chance a shape gets coloured in. */
  readonly fillChance: number;
  /** Distance between colouring passes as a multiple of the fill stroke's width; above 1 leaves white gaps. */
  readonly fillSpacing: number;
  /** How far colouring spills over the outline, as a fraction of the shape's size. */
  readonly overshoot: number;
  /** 0: the bare minimum. 1: some details. 2: lots of details. */
  readonly detail: 0 | 1 | 2;
  /** Hatched shading on one side of shapes. */
  readonly shading: boolean;
  /** How much proportions vary from the "right" ones, as a fraction. */
  readonly proportion: number;
  /** Chance of a blue sky strip along the top instead of a coloured-in sky. */
  readonly skyStrip: number;
  /** Chance of a ground line under the picture. */
  readonly groundLine: number;
  /** Chance a stroke breaks into pieces. */
  readonly breaks: number;
  /** Pressing hard: crayon covers more of the paper's grain. */
  readonly heavyPressure: boolean;
}

const bandStyles: Record<StyleBand, AgeStyle> = {
  "5-6": {
    band: "5-6",
    lineWidth: 11,
    wobble: { amp: 7, tremor: 1.6, wavelength: 60 },
    closureGap: 26,
    fillChance: 0.55,
    fillSpacing: 1.7,
    overshoot: 0.12,
    detail: 0,
    shading: false,
    proportion: 0.3,
    skyStrip: 0.7,
    groundLine: 0.5,
    breaks: 0.05,
    heavyPressure: false,
  },
  "7-9": {
    band: "7-9",
    lineWidth: 8,
    wobble: { amp: 4, tremor: 1, wavelength: 80 },
    closureGap: 12,
    fillChance: 0.8,
    fillSpacing: 1.15,
    overshoot: 0.05,
    detail: 1,
    shading: false,
    proportion: 0.15,
    skyStrip: 0.4,
    groundLine: 0.9,
    breaks: 0.02,
    heavyPressure: false,
  },
  "10-12": {
    band: "10-12",
    lineWidth: 5,
    wobble: { amp: 2, tremor: 0.5, wavelength: 110 },
    closureGap: 5,
    fillChance: 0.95,
    fillSpacing: 0.85,
    overshoot: 0.015,
    detail: 2,
    shading: true,
    proportion: 0.07,
    skyStrip: 0.1,
    groundLine: 1,
    breaks: 0,
    heavyPressure: false,
  },
};

export function styleFor(band: StyleBand, edgeCases: readonly DrawingEdgeCase[]): AgeStyle {
  let s: AgeStyle = bandStyles[band];
  if (edgeCases.includes("very_rough")) {
    s = {
      ...s,
      lineWidth: s.lineWidth * 1.3,
      wobble: { amp: s.wobble.amp * 2.6 + 4, tremor: s.wobble.tremor * 3, wavelength: s.wobble.wavelength * 0.7 },
      closureGap: s.closureGap * 2 + 20,
      fillChance: Math.min(1, s.fillChance + 0.1),
      fillSpacing: s.fillSpacing * 1.6,
      overshoot: s.overshoot + 0.2,
      detail: 0,
      shading: false,
      proportion: s.proportion * 2 + 0.2,
      breaks: 0.35,
    };
  }
  if (edgeCases.includes("heavy_colour")) {
    s = { ...s, fillChance: 1, fillSpacing: 0.5, skyStrip: 0, groundLine: 1, heavyPressure: true, lineWidth: s.lineWidth * 1.2 };
  }
  return s;
}

/** The brushes a child of this age reaches for in this medium. */
export interface Kit {
  readonly outline: Brush;
  readonly fill: Brush;
  /** For fine lines and shading. */
  readonly fine: Brush;
  /** "flat": a paint-bucket fill (screen only). "scribble": coloured in by hand. */
  readonly fillMethod: "flat" | "scribble";
}

export function kitFor(medium: Medium, band: StyleBand, variant: number): Kit {
  if (medium === "screen") {
    const b = screenBrushes;
    const kits: readonly Kit[] =
      band === "5-6"
        ? [
            { outline: b.marker, fill: b.crayon, fine: b.pen, fillMethod: "scribble" },
            { outline: b.pen, fill: b.bucket, fine: b.pen, fillMethod: "flat" },
            { outline: b.crayon, fill: b.crayon, fine: b.crayon, fillMethod: "scribble" },
          ]
        : [
            { outline: b.pen, fill: b.bucket, fine: b.pen, fillMethod: "flat" },
            { outline: b.pen, fill: b.marker, fine: b.pen, fillMethod: "scribble" },
            { outline: b.marker, fill: b.crayon, fine: b.pen, fillMethod: "scribble" },
          ];
    return kits[variant % kits.length] as Kit;
  }
  const p = paperBrushes;
  const kits: readonly Kit[] =
    band === "10-12"
      ? [
          { outline: p.pencil, fill: p.pencil, fine: p.pencil, fillMethod: "scribble" },
          { outline: p.felt, fill: p.marker, fine: p.felt, fillMethod: "scribble" },
          { outline: p.pencil, fill: p.crayon, fine: p.pencil, fillMethod: "scribble" },
        ]
      : [
          { outline: p.crayon, fill: p.crayon, fine: p.crayon, fillMethod: "scribble" },
          { outline: p.marker, fill: p.marker, fine: p.felt, fillMethod: "scribble" },
          { outline: p.felt, fill: p.crayon, fine: p.felt, fillMethod: "scribble" },
        ];
  return kits[variant % kits.length] as Kit;
}
