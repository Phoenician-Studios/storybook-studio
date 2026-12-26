"use client";

import { AiHelperLabel } from "./AiHelperLabel";
import type { AiLabelView } from "./types";

/**
 * The page's picture when an AI version is in the book (SS-86): the AI image
 * with its "AI helper" label, and the one-tap undo back to the child's own
 * drawing. It covers the drawing canvas, so nothing is drawn on the original
 * by accident while it isn't shown; the original is always kept.
 */
export function AiPictureOverlay({
  imageUrl,
  label,
  hasDrawing = true,
  busy = false,
  onKeepOriginal,
}: {
  imageUrl: string;
  label: AiLabelView;
  /** False when nothing is drawn under it (a page picture, SS-237): the undo then opens an empty page to draw on. */
  hasDrawing?: boolean;
  busy?: boolean;
  onKeepOriginal: () => void;
}) {
  return (
    <div data-testid="ai-picture" className="absolute inset-0 z-10 bg-white">
      {/* Signed, short-lived URL from our own origin. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={imageUrl} alt={hasDrawing ? "The computer's version of your picture" : "The picture a computer made for this page"} className="h-full w-full object-contain" />
      <AiHelperLabel label={label} kid className="absolute left-2 top-2" />
      <button
        type="button"
        disabled={busy}
        onClick={onKeepOriginal}
        className="absolute bottom-2 right-2 inline-flex min-h-14 items-center gap-2 rounded-2xl border-2 border-marigold bg-white px-4 text-[17px] font-bold text-ink disabled:opacity-50 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal"
      >
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
          <path d="M9 14L4 9l5-5" />
          <path d="M4 9h10a6 6 0 010 12h-3" />
        </svg>
        {hasDrawing ? "Use my drawing" : "Draw my own"}
      </button>
    </div>
  );
}
