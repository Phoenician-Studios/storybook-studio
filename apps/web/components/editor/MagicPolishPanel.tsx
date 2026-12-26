"use client";

import { useState } from "react";
import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import { AiVersionPicker } from "@/components/ai/AiVersionPicker";
import type { AiLabelView, PagePictureView } from "@/components/ai/types";
import type { MagicPolishActionResult, MagicPolishStatus } from "@/lib/magicPolish/actions";
import type { MagicPolishStyle } from "@storybook-studio/db/access";
import { MagicPolishStyleSlider, magicPolishStartStyle } from "./MagicPolishStyleSlider";
import { pictureRequestMaxPolls, pictureRequestPollMs, useAiPictureRequest, type PictureChoiceActions } from "./useAiPictureRequest";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";

export const magicPolishPollMs = pictureRequestPollMs;
export const magicPolishMaxPolls = pictureRequestMaxPolls;

export interface MagicPolishActions extends PictureChoiceActions {
  readonly request: (input: { pageId: string; style: MagicPolishStyle }) => Promise<MagicPolishActionResult>;
  readonly status: (input: { pageId: string }) => Promise<MagicPolishActionResult>;
}

/**
 * Magic Polish (SS-84; boards "6 · Page editor" for the entry and "7 · Magic
 * Polish" for the picker). The child taps "Try Magic Polish" and the page's
 * own saved drawing is sent; there is no prompt or text box. While the
 * request is queued or running the panel asks how it is going, then reloads
 * the page's view so the versions that passed moderation appear, and opens
 * the picker.
 *
 * The picker opens on "Keep my drawing" every time and never pre-selects an
 * AI version (`AiVersionPicker`, keyed per opening). The original is never
 * changed: choosing a version only puts it in the book, and the child can go
 * back to their drawing here or with "Use my drawing" on the page at any
 * time. Every AI version carries the "AI helper" label. A failure says only
 * that it didn't work; never why.
 *
 * The style slider (SS-85, "How much magic?") picks how far the versions may
 * move from the drawing, from "My drawing" to "Storybook". It starts at the
 * "My drawing" end every time the panel opens, and its step is sent with the
 * request. "Try new versions" at another step makes a new request; the
 * original stays as it is.
 */
export function MagicPolishPanel({
  pageId,
  label,
  picture,
  madeBy,
  latest,
  drawingSaves = 0,
  actions,
  onPictureChange,
}: {
  pageId: string;
  label: AiLabelView;
  /** The page's picture: the original and the versions that passed moderation, from the server. */
  picture: PagePictureView;
  madeBy: string;
  /** The page's latest request when the page loaded. */
  latest: MagicPolishStatus | null;
  /**
   * How many drawing saves have landed since the page loaded. A save makes a
   * new original, so versions of the one before it are no longer offered
   * (the server lists only versions of the current original), and a page
   * that had no drawing has one now.
   */
  drawingSaves?: number;
  actions: MagicPolishActions;
  /** The picture the book shows after a choice (an AI version or the original). */
  onPictureChange: (picture: PagePictureView) => void;
}) {
  const hasDrawing = picture.originalImageUrl !== null || drawingSaves > 0;
  // Not remembered between openings: every opening starts at "My drawing".
  const [style, setStyle] = useState<MagicPolishStyle>(magicPolishStartStyle);
  const { phase, shown, busy, ask, confirm, openPicker, close } = useAiPictureRequest({
    pageId,
    feature: "magic_polish",
    picture,
    latest,
    drawingSaves,
    request: () => actions.request({ pageId, style }),
    status: actions.status,
    choices: actions,
    onPictureChange,
  });

  const picking = phase.kind === "picking" || phase.kind === "saving";
  const hasVersions = shown.versions.length > 0;

  return (
    <section aria-labelledby="magic-polish-heading" data-testid="magic-polish" className="flex flex-col gap-3 rounded-3xl border-2 border-ai/30 bg-white p-4 text-ink">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="grid h-[52px] w-[52px] flex-none place-items-center rounded-2xl bg-ai-soft" aria-hidden="true">
          <SparkleIcon />
        </span>
        <span className="flex flex-1 basis-[180px] flex-col">
          <h2 id="magic-polish-heading" className="font-story text-[20px] font-semibold">
            Magic Polish
          </h2>
          <span className="text-[15px] text-ink-muted">Try a shiny version. Yours stays safe.</span>
        </span>
        <AiHelperLabel label={label} />
      </div>

      <div aria-live="polite" className="flex flex-col gap-2">
        {phase.kind === "asking" || phase.kind === "working" ? (
          <p className="text-[17px] font-bold text-ai" data-testid="magic-polish-working">
            Making magic versions of your drawing… Your drawing stays just as it is.
          </p>
        ) : null}
        {phase.kind === "saved" ? (
          <p className="text-[17px] font-bold">{phase.original ? "Your drawing is in your book." : "That one is in your book. Your drawing is always kept."}</p>
        ) : null}
        {!hasDrawing && phase.kind === "idle" ? <p className="text-[17px]">Draw a picture first. Then Magic Polish can make shiny versions of it.</p> : null}
        {phase.kind === "none_made" ? <p className="text-[17px]">No magic versions this time. Your drawing is safe and still in your book.</p> : null}
        {phase.kind === "unavailable" ? (
          <p className="text-[17px]" data-testid="magic-polish-unavailable">
            Magic Polish isn’t working right now. Your drawing is safe and still in your book.
          </p>
        ) : null}
      </div>

      {picking ? (
        <AiVersionPicker
          key={phase.opened}
          picture={shown}
          madeBy={madeBy}
          madeFrom="drawing"
          busy={phase.kind === "saving"}
          onConfirm={(versionId) => void confirm(versionId, phase.opened)}
        />
      ) : null}

      {!picking && hasDrawing ? <MagicPolishStyleSlider value={style} disabled={busy} onChange={setStyle} /> : null}

      <div className="flex flex-wrap gap-2">
        {picking ? (
          <button type="button" onClick={close} className={`min-h-14 rounded-[14px] border-2 border-line bg-white px-5 text-[18px] font-bold text-ink ${focus}`}>
            Close
          </button>
        ) : (
          <>
            {hasVersions ? (
              <button
                type="button"
                disabled={busy}
                onClick={openPicker}
                className={`min-h-14 flex-1 rounded-[14px] bg-teal px-5 text-[18px] font-bold text-white disabled:opacity-60 ${focus}`}
              >
                Choose a picture
              </button>
            ) : null}
            <button
              type="button"
              disabled={busy || !hasDrawing}
              onClick={() => void ask()}
              className={`min-h-14 flex-1 rounded-[14px] border-2 border-ai/30 bg-white px-5 text-[18px] font-bold text-ai disabled:opacity-60 ${focus}`}
            >
              {hasVersions ? "Try new versions" : "Try Magic Polish"}
            </button>
          </>
        )}
      </div>
    </section>
  );
}

function SparkleIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="text-ai" aria-hidden="true">
      <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
      <path d="M19 16l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" />
    </svg>
  );
}
