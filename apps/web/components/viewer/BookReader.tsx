"use client";

import type { TrimId } from "@storybook-studio/book-layout";
import { useCallback, useState } from "react";
import type { AiLabelView } from "@/components/ai/types";
import { postReadBack, ReadBackButton, type ClipPlayer, type ReadBackWords } from "@/components/editor/ReadBackButton";
import type { FlipbookPageView } from "@/components/preview/flipbookTypes";
import { RefreshingFlipbook } from "@/components/preview/RefreshingFlipbook";
import type { ReadBackResult } from "@/lib/readBack/types";

/** One page at a time when the book has less room than this (phones held upright). */
export const SINGLE_PAGE_BELOW_PX = 560;
/** The widest one page gets on a big screen. */
const PAGE_WIDTH_PX = 440;

/** What the viewer needs to offer read-aloud: decided on the server, checked again by the endpoint on every tap. */
export interface ReadAloudView {
  /** The "Computer voice" label (packages/ai `aiOutputLabel("read_aloud")`). */
  readonly label: AiLabelView;
  /** The story pages this reader may hear. */
  readonly pageIds: readonly string[];
}

/**
 * The web flipbook viewer (SS-102): an approved book's pages as a flipbook
 * (the SS-94 component: print order, a page turn, arrow keys, big buttons,
 * no motion when the device asks for less), two pages side by side on a
 * desktop or tablet and one at a time on a phone.
 *
 * Read-aloud is optional and per page: under the book, one "Hear page N"
 * button for each open story page that has words, when the server offered
 * it. A tap posts the page's ID to our own read-back endpoint (SS-78), which
 * reads that page's saved words with a computer voice; the request carries no
 * text, and the audio plays once from this tab's memory. Nothing plays by
 * itself, and turning the page stops the voice. Every button carries the
 * "Computer voice" label.
 */
export function BookReader({
  trim,
  pages,
  picturesExpireInMs,
  readAloud,
  fetchAudio = postReadBack,
  createPlayer,
}: {
  trim: TrimId;
  pages: readonly FlipbookPageView[];
  picturesExpireInMs: number | null;
  /** Null when read-aloud isn't offered to this reader. */
  readAloud: ReadAloudView | null;
  /** Tests pass fakes. */
  fetchAudio?: (pageId: string) => Promise<ReadBackResult>;
  createPlayer?: (url: string) => ClipPlayer;
}) {
  const [shown, setShown] = useState<readonly number[]>([1]);
  const onShownPagesChange = useCallback((numbers: readonly number[]) => setShown(numbers), []);

  return (
    <div className="flex w-full flex-col items-center gap-4">
      <RefreshingFlipbook
        trim={trim}
        pages={pages}
        preflight={false}
        picturesExpireInMs={picturesExpireInMs}
        pageWidthPx={PAGE_WIDTH_PX}
        singlePageBelowPx={SINGLE_PAGE_BELOW_PX}
        onShownPagesChange={onShownPagesChange}
      />
      {readAloud ? (
        <ul aria-label="Read aloud" className="m-0 flex w-full list-none flex-col items-start gap-3 p-0">
          {listenable(pages, shown, readAloud.pageIds).map(({ pageId, numbers }) => (
            // Keyed by the page: turning to another page unmounts the button, which stops the voice.
            <li key={pageId}>
              <ReadBackButton
                pageId={pageId}
                label={readAloud.label}
                fetchAudio={fetchAudio}
                words={wordsFor(numbers)}
                flushFirst={false}
                {...(createPlayer ? { createPlayer } : {})}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** The open story pages with words that this reader may hear, one entry per story page (a spread's two halves are one page). */
export function listenable(
  pages: readonly FlipbookPageView[],
  shown: readonly number[],
  allowed: readonly string[],
): { pageId: string; numbers: number[] }[] {
  const result: { pageId: string; numbers: number[] }[] = [];
  for (const number of shown) {
    const page = pages[number - 1];
    if (!page || page.kind !== "story" || page.text.trim() === "" || !allowed.includes(page.pageId)) continue;
    const entry = result.find((r) => r.pageId === page.pageId);
    if (entry) entry.numbers.push(number);
    else result.push({ pageId: page.pageId, numbers: [number] });
  }
  return result;
}

function wordsFor(numbers: readonly number[]): ReadBackWords {
  const name = numbers.length > 1 ? `pages ${numbers[0]}–${numbers[numbers.length - 1]}` : `page ${numbers[0]}`;
  return {
    hear: `Hear ${name}`,
    reading: `Reading ${name}…`,
    needsWords: "This page has no words to read.",
    unavailable: "The voice isn’t available right now. You can read this page out loud!",
  };
}
