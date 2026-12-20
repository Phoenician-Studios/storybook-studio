import type { Box } from "./box";
import { BLEED_IN, SAFE_INSET_IN, trimSizes, type TrimId } from "./trim";

/**
 * Book themes: fonts, colors and a page border, shared by the editor, the
 * preview and the print renderer. The first five follow the Preview mockup;
 * Ocean, Lavender, Bubblegum and Cocoa came later (SS-133, Phase 2) and use
 * the same fonts and border styles. Each theme still needs a vendor print test
 * before launch (SS-44): screen colors can shift in print, so treat these
 * values as starting points.
 *
 * A book stores its theme by ID (`theme.palette_key` in packages/db), so
 * never rename or remove an ID: add new ones at the end.
 */
export const themeIds = ["night_sky", "meadow", "sunrise", "marigold", "berry", "ocean", "lavender", "bubblegum", "cocoa"] as const;
export type ThemeId = (typeof themeIds)[number];

export const borderStyles = ["none", "line", "dots", "stars", "leaves", "scallop"] as const;
export type BorderStyle = (typeof borderStyles)[number];

/**
 * Fonts a theme may use. All are under the SIL Open Font License, which
 * allows embedding in printed books and PDFs, and are self-hosted (no font
 * service). `Andika` would be a good early-reader option later; it isn't
 * bundled yet.
 */
export const printFonts = {
  fredoka: { family: "Fredoka", license: "OFL-1.1" },
  atkinson: { family: "Atkinson Hyperlegible", license: "OFL-1.1" },
} as const;
export type PrintFont = keyof typeof printFonts;

/** The weights each font prints at, for body text and for titles. Self-hosted and print-embedded at these weights only. */
export const printFontWeights: Readonly<Record<PrintFont, { readonly text: number; readonly title: number }>> = {
  fredoka: { text: 500, title: 600 },
  atkinson: { text: 400, title: 700 },
};

export interface Theme {
  readonly id: ThemeId;
  readonly name: string;
  /** Cover background. */
  readonly coverColor: string;
  /** Title and author text on the cover. Contrast with `coverColor` is at least 4.5:1 (tested). */
  readonly coverTextColor: string;
  /** Page text: dark ink on white paper, the same for every theme for legibility. */
  readonly pageTextColor: string;
  /** Border and small decorations on the pages. */
  readonly accentColor: string;
  readonly border: BorderStyle;
  readonly titleFont: PrintFont;
  readonly textFont: PrintFont;
}

const INK = "#1E2740";

export const themes: Readonly<Record<ThemeId, Theme>> = {
  night_sky: {
    id: "night_sky",
    name: "Night sky",
    coverColor: "#1D3A6B",
    coverTextColor: "#FFF9F0",
    pageTextColor: INK,
    accentColor: "#2C6FA3",
    border: "stars",
    titleFont: "fredoka",
    textFont: "fredoka",
  },
  meadow: {
    id: "meadow",
    name: "Meadow",
    coverColor: "#3E7B5B",
    coverTextColor: "#FFF9F0",
    pageTextColor: INK,
    accentColor: "#3E7B5B",
    border: "leaves",
    titleFont: "fredoka",
    textFont: "fredoka",
  },
  sunrise: {
    id: "sunrise",
    name: "Sunrise",
    // Coral behind text uses the deeper #B8432A (Foundations board): the mockup's #E8613C
    // reaches only 3.2:1 with light text and 4.4:1 with ink.
    coverColor: "#B8432A",
    coverTextColor: "#FFF9F0",
    pageTextColor: INK,
    accentColor: "#E8613C",
    border: "dots",
    titleFont: "fredoka",
    textFont: "atkinson",
  },
  marigold: {
    id: "marigold",
    name: "Marigold",
    coverColor: "#F4B23E",
    // Marigold is light, so it takes dark text (the Foundations board: "ink text only").
    coverTextColor: INK,
    pageTextColor: INK,
    accentColor: "#D28A10",
    border: "scallop",
    titleFont: "fredoka",
    textFont: "fredoka",
  },
  berry: {
    id: "berry",
    name: "Berry",
    coverColor: "#8C2F5A",
    coverTextColor: "#FFF9F0",
    pageTextColor: INK,
    accentColor: "#8C2F5A",
    border: "line",
    titleFont: "fredoka",
    textFont: "atkinson",
  },
  ocean: {
    id: "ocean",
    name: "Ocean",
    // The app's teal (Foundations board), which takes light text.
    coverColor: "#0B6E6A",
    coverTextColor: "#FFF9F0",
    pageTextColor: INK,
    accentColor: "#0B6E6A",
    border: "scallop",
    titleFont: "fredoka",
    textFont: "fredoka",
  },
  lavender: {
    id: "lavender",
    name: "Lavender",
    // A muted purple: bright purples fall outside what most print presses can reproduce.
    coverColor: "#5E4A9C",
    coverTextColor: "#FFF9F0",
    pageTextColor: INK,
    accentColor: "#5E4A9C",
    border: "stars",
    titleFont: "fredoka",
    textFont: "atkinson",
  },
  bubblegum: {
    id: "bubblegum",
    name: "Bubblegum",
    // Light, so it takes dark text, like Marigold.
    coverColor: "#F4B6C8",
    coverTextColor: INK,
    pageTextColor: INK,
    accentColor: "#C4486F",
    border: "dots",
    titleFont: "fredoka",
    textFont: "fredoka",
  },
  cocoa: {
    id: "cocoa",
    name: "Cocoa",
    coverColor: "#6B4A2E",
    coverTextColor: "#FFF9F0",
    pageTextColor: INK,
    accentColor: "#6B4A2E",
    border: "leaves",
    titleFont: "fredoka",
    textFont: "atkinson",
  },
};

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && (themeIds as readonly string[]).includes(value);
}

/** How far the page border sits inside the trim edge, and its thickness, in inches. */
export const BORDER_INSET_IN = 0.3;
export const BORDER_WIDTH_IN = 0.08;

/**
 * Where a single page's border is drawn, in inches from the bleed edge (like
 * every other box). It sits inside the trim, far enough in not to be cut, and
 * outside the safe area, so it never overlaps the words.
 */
export function borderBox(trim: TrimId): Box {
  const { widthIn, heightIn } = trimSizes[trim];
  return {
    x: BLEED_IN + BORDER_INSET_IN,
    y: BLEED_IN + BORDER_INSET_IN,
    width: widthIn - 2 * BORDER_INSET_IN,
    height: heightIn - 2 * BORDER_INSET_IN,
  };
}

/** The border must stay between the trim edge and the safe area. Checked in tests. */
export const BORDER_FITS_MARGIN = BORDER_INSET_IN + BORDER_WIDTH_IN <= SAFE_INSET_IN;

/** WCAG contrast ratio between two `#RRGGBB` colors (1–21). */
export function contrastRatio(a: string, b: string): number {
  const [la, lb] = [luminance(a), luminance(b)];
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m?.[1]) throw new Error(`Not a #RRGGBB color: ${hex}`);
  const n = parseInt(m[1], 16);
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}
