"use client";

import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import type { AiLabelView } from "@/components/ai/types";
import { stillEmptyText, storyDraftFailureText, useStoryDraft, type WriteStoryDraft } from "@/components/planner/useStoryDraft";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";

/**
 * Above a page with no words yet, on a book whose plan has enough story
 * (SS-247): one tap has AI write first words onto every empty page, this one
 * included. For an author who came to the pages before they had any words.
 * The server decides who sees it, and never writes over words. `useDraftedWords`
 * puts the words on the open page.
 */
export function WriteEmptyPages({
  bookId,
  label,
  empty,
  write,
}: {
  bookId: string;
  label: AiLabelView;
  /** Whether this page still has no words. */
  empty: boolean;
  write: WriteStoryDraft;
}) {
  const { state, start } = useStoryDraft(bookId, write);

  if (state.kind === "written") {
    return (
      <section aria-label="Words for the empty pages" className="flex flex-col items-start gap-1 rounded-[18px] bg-ai-soft p-4 text-ink">
        <p role="status" className="text-[17px] font-bold">
          {state.count === 1 ? "1 page has its first words." : `${state.count} pages have their first words.`} Change anything you like, or undo them on each page.
        </p>
        {state.missing.length > 0 ? <p className="text-[17px]">{stillEmptyText(state.missing)}</p> : null}
      </section>
    );
  }
  if (!empty && state.kind !== "writing") return null;
  return (
    <section aria-labelledby="write-empty-h" className="flex flex-col items-start gap-3 rounded-[18px] bg-ai-soft p-4 text-ink">
      <div className="flex w-full flex-wrap items-center gap-2">
        <h2 id="write-empty-h" className="flex-1 text-[20px] font-semibold">
          This page has no words yet
        </h2>
        <AiHelperLabel label={label} />
      </div>
      <p className="text-[17px]">Write them below, or have a computer helper write first words onto every empty page from your story. You can change all of them.</p>
      <button type="button" disabled={state.kind === "writing"} onClick={() => void start()} className={`min-h-[60px] rounded-[18px] border-2 border-ai bg-white px-6 text-[18px] font-bold text-ink disabled:opacity-60 ${focus}`}>
        Write my empty pages
      </button>
      <div aria-live="polite" className="text-[17px] font-bold">
        {state.kind === "writing" ? <p className="text-ai">Writing your pages from your story… This can take a minute.</p> : null}
        {state.kind === "idle" && state.failure ? <p>{storyDraftFailureText[state.failure]}</p> : null}
      </div>
    </section>
  );
}
