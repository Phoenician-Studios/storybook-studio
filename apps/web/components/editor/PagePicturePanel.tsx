"use client";

import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import { AiVersionPicker } from "@/components/ai/AiVersionPicker";
import type { AiLabelView, PagePictureView } from "@/components/ai/types";
import type { PagePictureActionResult, PagePictureRefusal } from "@/lib/pagePicture/actions";
import { useAiPictureRequest, type PictureChoiceActions, type PictureRequestResult, type PictureRequestStatus } from "./useAiPictureRequest";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";

const explained: Readonly<Record<PagePictureRefusal, string>> = {
  no_words: "Write some words on this page first. Then it can have a picture.",
  words_only: "This page only has room for words. Pick a layout with a picture first.",
};
const refusals: readonly PagePictureRefusal[] = ["no_words", "words_only"];

export interface PagePictureActions extends PictureChoiceActions {
  readonly request: (input: { pageId: string }) => Promise<PagePictureActionResult>;
  readonly status: (input: { pageId: string }) => Promise<PictureRequestResult>;
}

/**
 * Page pictures (SS-237, owner decision 2026-12-26): AI paints storybook
 * pictures from the words saved on this page. No board shows this panel, so
 * it follows Magic Polish's (boards "6 · Page editor" and "7 · Magic
 * Polish"). One tap asks; there is no prompt or text box.
 *
 * The picker opens on what the author has (their drawing, or no picture) and
 * never pre-selects an AI picture. A drawing is never changed or deleted, and
 * the author can go back at any time. Every picture carries the "AI helper"
 * label. A failure says only that it didn't work, except for the two things
 * the author can put right: no words yet, or a layout with no picture.
 */
export function PagePicturePanel({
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
  /** The page's picture: the author's drawing, if any, and the versions that passed moderation, from the server. */
  picture: PagePictureView;
  madeBy: string;
  /** The page's latest request when the page loaded. */
  latest: PictureRequestStatus | null;
  /** How many drawing saves have landed since the page loaded (`useAiPictureRequest`). */
  drawingSaves?: number;
  actions: PagePictureActions;
  /** The picture the book shows after a choice (an AI picture, or the author's own page). */
  onPictureChange: (picture: PagePictureView) => void;
}) {
  const { phase, shown, busy, ask, confirm, openPicker, close } = useAiPictureRequest<PagePictureRefusal>({
    pageId,
    feature: "page_picture",
    picture,
    latest,
    drawingSaves,
    request: () => actions.request({ pageId }),
    status: actions.status,
    choices: actions,
    refusals,
    onPictureChange,
  });
  const picking = phase.kind === "picking" || phase.kind === "saving";
  const hasVersions = shown.versions.length > 0;
  const hasDrawing = picture.originalImageUrl !== null || drawingSaves > 0;

  return (
    <section aria-labelledby="page-picture-heading" data-testid="page-pictures" className="flex flex-col gap-3 rounded-3xl border-2 border-ai/30 bg-white p-4 text-ink">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="grid h-[52px] w-[52px] flex-none place-items-center rounded-2xl bg-ai-soft" aria-hidden="true">
          <PictureIcon />
        </span>
        <span className="flex flex-1 basis-[180px] flex-col">
          <h2 id="page-picture-heading" className="font-story text-[20px] font-semibold">
            Picture from my words
          </h2>
          <span className="text-[15px] text-ink-muted">See the words on this page as a storybook picture.</span>
        </span>
        <AiHelperLabel label={label} />
      </div>

      <div aria-live="polite" className="flex flex-col gap-2">
        {busy ? (
          <p className="text-[17px] font-bold text-ai" data-testid="page-pictures-working">
            Painting pictures from your words… {hasDrawing ? "Your drawing stays just as it is." : "You can keep writing."}
          </p>
        ) : null}
        {phase.kind === "saved" ? <p className="text-[17px] font-bold">{savedMessage(phase.original, hasDrawing)}</p> : null}
        {phase.kind === "none_made" ? <p className="text-[17px]">No pictures this time. Nothing on your page changed.</p> : null}
        {phase.kind === "refused" ? (
          <p className="text-[17px]" data-testid="page-pictures-refused">
            {explained[phase.reason]}
          </p>
        ) : null}
        {phase.kind === "unavailable" ? (
          <p className="text-[17px]" data-testid="page-pictures-unavailable">
            Page pictures aren’t working right now. Nothing on your page changed.
          </p>
        ) : null}
      </div>

      {picking ? (
        <AiVersionPicker
          key={phase.opened}
          picture={shown}
          madeBy={madeBy}
          madeFrom="words"
          busy={phase.kind === "saving"}
          onConfirm={(versionId) => void confirm(versionId, phase.opened)}
        />
      ) : null}

      <div className="flex flex-wrap gap-2">
        {picking ? (
          <button type="button" onClick={close} className={`min-h-14 rounded-[14px] border-2 border-line bg-white px-5 text-[18px] font-bold text-ink ${focus}`}>
            Close
          </button>
        ) : (
          <>
            {hasVersions ? (
              <button type="button" disabled={busy} onClick={openPicker} className={`min-h-14 flex-1 rounded-[14px] bg-teal px-5 text-[18px] font-bold text-white disabled:opacity-60 ${focus}`}>
                Choose a picture
              </button>
            ) : null}
            <button
              type="button"
              disabled={busy}
              onClick={() => void ask()}
              className={`min-h-14 flex-1 rounded-[14px] border-2 border-ai/30 bg-white px-5 text-[18px] font-bold text-ai disabled:opacity-60 ${focus}`}
            >
              {hasVersions ? "Make new pictures" : "Make a picture"}
            </button>
          </>
        )}
      </div>
    </section>
  );
}

function savedMessage(original: boolean, hasDrawing: boolean): string {
  if (original) return hasDrawing ? "Your drawing is in your book." : "This page has no picture for now.";
  return hasDrawing ? "That one is in your book. Your drawing is always kept." : "That one is in your book.";
}

function PictureIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-ai" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <circle cx="8.5" cy="9.5" r="1.6" />
      <path d="M4 17l5-4.5 3.5 3L16 11l4.5 5" />
    </svg>
  );
}
