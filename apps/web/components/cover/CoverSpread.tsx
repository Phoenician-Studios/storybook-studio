import type { CSSProperties } from "react";
import { backCoverText, COVER_TYPE, coverBylineBox, coverTitleBox, printFonts, printFontWeights, spineTextFits, type Box, type CoverGeometry, type Theme } from "@storybook-studio/book-layout";

/** A box as percentages of the whole cover sheet, so the drawing scales with its container. */
function place(b: Box, g: CoverGeometry): CSSProperties {
  return {
    position: "absolute",
    left: `${(b.x / g.sheetBox.width) * 100}%`,
    top: `${(b.y / g.sheetBox.height) * 100}%`,
    width: `${(b.width / g.sheetBox.width) * 100}%`,
    height: `${(b.height / g.sheetBox.height) * 100}%`,
  };
}

/** A print size in inches as a share of the sheet's width (`cqi`), so the preview's text wraps as in print. */
function size(inches: number, g: CoverGeometry): string {
  return `${(inches / g.sheetBox.width) * 100}cqi`;
}

/**
 * The wraparound cover as it will print: back, spine and front from
 * `coverGeometry`, the module the print renderer uses, in the chosen theme.
 * Dashed lines mark the trim and the spine folds; text sits inside the safe
 * areas. The title box, the back text (blurb, then dedication) and the type
 * sizes come from `coverTitleBox`, `backCoverText` and `COVER_TYPE`, which the
 * print renderer uses too, so text wraps the same way. The title goes on the spine only when `spineTextFits`, as in print. Decorative: the fields beside it
 * hold the same words, so it is hidden from screen readers.
 */
export function CoverSpread({
  geometry: g,
  theme,
  title,
  byline,
  backBlurb,
  dedication,
}: {
  geometry: CoverGeometry;
  theme: Theme;
  title: string;
  /** The book credit under the title (SS-92), as print sets it; null while no page is credited. */
  byline: string | null;
  backBlurb: string;
  dedication: string;
}) {
  const titleFont = printFonts[theme.titleFont].family;
  const textFont = printFonts[theme.textFont].family;
  const trimLine = "1px dashed rgba(255,255,255,.7)";
  return (
    <div
      aria-hidden="true"
      data-testid="cover-spread"
      className="relative w-full overflow-hidden rounded-md shadow-[0_18px_36px_rgba(30,39,64,.28)]"
      style={{ aspectRatio: `${g.sheetBox.width} / ${g.sheetBox.height}`, background: theme.coverColor, color: theme.coverTextColor, containerType: "inline-size" }}
    >
      {(
        [
          ["back", g.backTrimBox],
          ["spine", g.spineBox],
          ["front", g.frontTrimBox],
        ] as const
      ).map(([id, b]) => (
        <div key={id} data-panel={id} style={{ ...place(b, g), outline: trimLine }} />
      ))}
      <div style={{ ...place(g.backSafeBox, g), overflow: "hidden" }}>
        <p
          data-testid="back-cover-text"
          className="whitespace-pre-wrap break-words"
          style={{ fontFamily: textFont, fontWeight: printFontWeights[theme.textFont].text, fontSize: size(COVER_TYPE.backText.fontSizeIn, g), lineHeight: COVER_TYPE.backText.lineHeight }}
        >
          {backCoverText(backBlurb, dedication)}
        </p>
      </div>
      {spineTextFits(g.spineWidthIn) ? (
        <div
          data-testid="spine-title"
          className="flex items-center justify-center overflow-hidden whitespace-nowrap"
          style={{ ...place(g.spineBox, g), writingMode: "vertical-rl", fontFamily: titleFont, fontWeight: printFontWeights[theme.titleFont].title, fontSize: size(COVER_TYPE.spine.fontSizeIn, g) }}
        >
          {title}
        </div>
      ) : null}
      <div
        data-testid="front-title"
        className="break-words text-center"
        style={{
          ...place(coverTitleBox(g), g),
          overflow: "hidden",
          fontFamily: titleFont,
          fontWeight: printFontWeights[theme.titleFont].title,
          fontSize: size(COVER_TYPE.title.fontSizeIn, g),
          lineHeight: COVER_TYPE.title.lineHeight,
        }}
      >
        {title}
      </div>
      {byline ? (
        <div
          data-testid="front-byline"
          className="break-words text-center"
          style={{
            ...place(coverBylineBox(g), g),
            overflow: "hidden",
            fontFamily: textFont,
            fontWeight: printFontWeights[theme.textFont].text,
            fontSize: size(COVER_TYPE.byline.fontSizeIn, g),
            lineHeight: COVER_TYPE.byline.lineHeight,
          }}
        >
          {byline}
        </div>
      ) : null}
    </div>
  );
}
