import { COPYRIGHT_LOGO, ORIGINAL_ART_TEXT, originalArtCaption, originalArtPageLayout, PAGE_TEXT, printSpecs, type Box, type TrimId } from "@storybook-studio/book-layout";
import type { AiLabelView } from "@/components/ai/types";
import type { FlipbookPageView } from "./flipbookTypes";
import { boxInView, pageFrame } from "./pageFrame";

const keepsakeNames = { about_the_author: "About the Author", copyright: "Copyright" } as const;
const keepsakeWaiting = {
  about_the_author: "This page fills in from the page credits.",
  copyright: "This page fills in when a grown-up approves the book.",
} as const;

/**
 * One printed page of the flipbook (SS-94), placed with the same boxes and
 * the same rules as the print renderer (workers/jobs/src/print/html.ts,
 * SS-97): the child's drawing (a whole-page export) sits at the bleed corner,
 * clipped to the picture box, and an AI version fills the box (cover); the
 * AI label sits at the picture's corner inside this page's safe area (on each
 * half of a spread), the words use `PAGE_TEXT`, and the keepsake pages use
 * print's type sizes. The "Original art" spread (SS-131) uses print's grid:
 * each kept original fitted whole into its box, captioned with its page, and
 * no AI label (they are the child's own drawings). In preflight mode the bleed shows outside the trim
 * line, with the safe area dashed.
 */
export function FlipbookPage({
  trim,
  page,
  side,
  pxPerIn,
  preflight,
  onPictureError,
}: {
  trim: TrimId;
  page: FlipbookPageView;
  side: "left" | "right";
  pxPerIn: number;
  preflight: boolean;
  /** A picture failed to load, for example because its signed URL expired. */
  onPictureError?: () => void;
}) {
  const layout = page.kind === "story" ? page.layout : "text_only";
  const part = page.kind === "story" ? page.part : "whole";
  const frame = pageFrame({ trim, layout, part, side, preflight });
  const { geometry, view } = frame;
  const at = (b: Parameters<typeof boxInView>[0]) => boxInView(b, view, pxPerIn);
  const label = page.kind === "blank" ? `Page ${page.number}, blank` : `Page ${page.number}`;

  return (
    <div
      role="group"
      aria-label={label}
      data-testid="flipbook-page"
      data-page-number={page.number}
      className="relative overflow-hidden bg-white"
      style={{ width: view.width * pxPerIn, height: view.height * pxPerIn }}
    >
      {page.kind === "story" && geometry.picture && page.imageUrl ? (
        <div className="absolute overflow-hidden" style={at(geometry.picture)}>
          {/* Signed, short-lived URL from our own origin. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={page.imageUrl}
            alt={page.aiLabel ? `Picture on page ${page.number}, made with an AI helper` : `The picture on page ${page.number}`}
            onError={onPictureError}
            {...(page.aiLabel
              ? // An AI version fills the picture box, as print fills it.
                { className: "block h-full w-full object-cover" }
              : // The child's drawing is a whole-page export from the bleed corner, the page's height tall:
                // print places it at the bleed corner and lets the picture box clip it.
                {
                  className: "absolute max-w-none",
                  style: { left: -geometry.picture.x * pxPerIn, top: -geometry.picture.y * pxPerIn, height: geometry.bleedBox.height * pxPerIn, width: "auto" },
                })}
          />
        </div>
      ) : null}
      {page.kind === "story" && geometry.picture && page.imageUrl && page.aiLabel ? (
        <PrintAiLabel label={page.aiLabel} pxPerIn={pxPerIn} at={labelAt(geometry.picture, frame.safe, view, pxPerIn)} />
      ) : null}
      {page.kind === "story" && geometry.text ? (
        <div
          className="story-text absolute m-0 overflow-hidden"
          style={{
            ...at(geometry.text),
            fontSize: PAGE_TEXT.fontSizeIn * pxPerIn,
            lineHeight: PAGE_TEXT.lineHeight,
            whiteSpace: "pre-wrap",
            overflowWrap: "break-word",
          }}
        >
          {page.text}
        </div>
      ) : null}
      {page.kind === "keepsake" ? (
        // Print's keepsake type (html.ts): a 0.36 in heading, then 0.2 in lines, from the safe area's top left.
        <div className="absolute flex flex-col overflow-hidden text-ink" style={at(frame.safe)}>
          <h3 className="font-story font-semibold" style={{ fontSize: 0.36 * pxPerIn, marginBottom: 0.2 * pxPerIn }}>
            {page.content?.heading ?? keepsakeNames[page.keepsake]}
          </h3>
          {(page.content?.lines ?? [keepsakeWaiting[page.keepsake]]).map((line, i) => (
            <p
              key={i}
              className={`m-0 font-story font-medium ${page.content ? "" : "text-ink-muted"}`}
              style={{ fontSize: 0.2 * pxPerIn, lineHeight: 1.4, marginBottom: 0.12 * pxPerIn }}
            >
              {line}
            </p>
          ))}
          {page.keepsake === "copyright" ? (
            // Our mark at the foot of the page, as print draws it (SS-223). Decorative: the page's words name us.
            // eslint-disable-next-line @next/next/no-img-element -- a static SVG from public/
            <img
              src="/brand/logo.svg"
              alt=""
              data-testid="copyright-logo"
              className="mt-auto min-h-0 object-contain object-left-bottom"
              style={{ flex: `0 1 ${COPYRIGHT_LOGO.heightIn * pxPerIn}px`, width: COPYRIGHT_LOGO.widthIn * pxPerIn }}
            />
          ) : null}
        </div>
      ) : null}
      {page.kind === "original_art" ? (
        <OriginalArt trim={trim} side={page.side} drawings={page.drawings} pxPerIn={pxPerIn} at={at} onPictureError={onPictureError} />
      ) : null}
      {preflight ? (
        <div aria-hidden="true" data-testid="print-guides" className="pointer-events-none absolute inset-0">
          {/* The bleed: everything outside the trim line is cut off. */}
          <div className="absolute border-solid border-coral/25" style={bleedShade(frame, pxPerIn)} />
          <div data-testid="trim-guide" className="absolute border-2 border-coral" style={at(frame.trim)} />
          <div data-testid="safe-guide" className="absolute border-2 border-dashed border-teal" style={at(frame.safe)} />
        </div>
      ) : null}
    </div>
  );
}

/** One page of the "Original art" spread, with print's boxes (`originalArtPageLayout`) and type sizes (html.ts `.art-*`). */
function OriginalArt({
  trim,
  side,
  drawings,
  pxPerIn,
  at,
  onPictureError,
}: {
  trim: TrimId;
  side: "left" | "right";
  drawings: Extract<FlipbookPageView, { kind: "original_art" }>["drawings"];
  pxPerIn: number;
  at: (b: Box) => ReturnType<typeof boxInView>;
  onPictureError?: () => void;
}) {
  const layout = originalArtPageLayout(printSpecs[trim], side, drawings.length);
  return (
    <>
      {layout.heading ? (
        <div className="absolute overflow-hidden text-ink" style={at(layout.heading)}>
          <h3 className="font-story font-semibold" style={{ fontSize: ORIGINAL_ART_TEXT.headingSizeIn * pxPerIn, lineHeight: 1.2 }}>
            {ORIGINAL_ART_TEXT.heading}
          </h3>
          <p className="m-0 font-story font-medium" style={{ fontSize: ORIGINAL_ART_TEXT.subtitleSizeIn * pxPerIn, lineHeight: 1.4 }}>
            {ORIGINAL_ART_TEXT.subtitle}
          </p>
        </div>
      ) : null}
      {drawings.map((drawing, i) => {
        const cell = layout.cells[i];
        if (!cell) return null;
        return (
          <figure key={drawing.page} data-testid="original-art" className="m-0">
            <div className="absolute" style={at(cell.picture)}>
              {drawing.imageUrl ? (
                // Signed, short-lived URL from our own origin.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={drawing.imageUrl} alt={`The first drawing for page ${drawing.page}`} onError={onPictureError} className="block h-full w-full object-contain" />
              ) : null}
            </div>
            <figcaption
              className="absolute overflow-hidden whitespace-nowrap text-center font-story font-medium text-ink"
              style={{ ...at(cell.caption), fontSize: ORIGINAL_ART_TEXT.captionSizeIn * pxPerIn, lineHeight: 1.4 }}
            >
              {originalArtCaption(drawing.page)}
            </figcaption>
          </figure>
        );
      })}
    </>
  );
}

/**
 * The AI label as print draws it (html.ts `.ai`): an outlined circle icon and
 * the label's words, sized in inches so it covers as much of the picture as
 * it will in the printed book. Screen readers also hear the kid text.
 */
function PrintAiLabel({ label, pxPerIn, at }: { label: AiLabelView; pxPerIn: number; at: { left: number; top: number } }) {
  const inch = (n: number) => n * pxPerIn;
  return (
    <span
      data-testid="ai-helper-label"
      className="absolute flex items-center bg-white font-story font-semibold text-ink"
      style={{
        ...at,
        gap: inch(0.05),
        fontSize: inch(0.14),
        lineHeight: 1.2,
        border: `${inch(0.01)}px solid currentColor`,
        borderRadius: inch(0.06),
        padding: `${inch(0.02)}px ${inch(0.06)}px`,
      }}
    >
      <span aria-hidden="true" className="flex-none rounded-full" style={{ width: inch(0.1), height: inch(0.1), border: `${inch(0.02)}px solid currentColor` }} />
      <span>{label.text}</span>
      <span className="sr-only">: {label.kidText}</span>
    </span>
  );
}

/** Where print puts the AI label: the picture's top left, moved inside this page's safe area. */
function labelAt(picture: Box, safe: Box, view: Box, pxPerIn: number) {
  return { left: (Math.max(picture.x, safe.x) - view.x) * pxPerIn, top: (Math.max(picture.y, safe.y) - view.y) * pxPerIn };
}

/** A border as wide as the bleed on each side, tinting the part that is cut off. */
function bleedShade(frame: ReturnType<typeof pageFrame>, pxPerIn: number) {
  const { trim, view } = frame;
  return {
    inset: 0,
    borderLeftWidth: (trim.x - view.x) * pxPerIn,
    borderTopWidth: (trim.y - view.y) * pxPerIn,
    borderRightWidth: (view.x + view.width - trim.x - trim.width) * pxPerIn,
    borderBottomWidth: (view.y + view.height - trim.y - trim.height) * pxPerIn,
  };
}
