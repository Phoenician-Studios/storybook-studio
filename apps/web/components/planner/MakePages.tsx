"use client";

import { storyPageCounts, type StoryPageCount } from "@storybook-studio/book-layout";
import Link from "next/link";
import { useState } from "react";
import type { MakePagesResult } from "@/lib/planner/actions";
import { noteActionError } from "@/lib/outdatedPage";
import type { PageIdeasChoiceInput, PageIdeasResult, PageIdeasState, PageIdeasView } from "@/lib/pageIdeas/types";
import { pageNote, planToOutline } from "@/lib/planner/outline";
import type { PlannerPlan } from "@/lib/planner/plans";
import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import type { StoryDraftAddResult, StoryDraftAskResult, StoryDraftView } from "@/lib/storyDraft/types";
import { PageIdeas } from "./PageIdeas";
import { StoryDraft } from "./StoryDraft";

const lengths: Readonly<Record<StoryPageCount, { name: string; picture: string }>> = {
  12: { name: "Short", picture: "📗" },
  16: { name: "Medium", picture: "📘" },
  24: { name: "Long", picture: "📚" },
};

export interface PageIdeasControls {
  readonly view: PageIdeasView;
  readonly onChange: (state: PageIdeasState) => void;
  readonly ask: (input: { bookId: string }) => Promise<PageIdeasResult>;
  readonly choose: (input: PageIdeasChoiceInput) => Promise<PageIdeasResult>;
}

export interface StoryDraftControls {
  readonly view: StoryDraftView;
  readonly ask: (input: { bookId: string }) => Promise<StoryDraftAskResult>;
  readonly add: (input: { pageId: string; text: string }) => Promise<StoryDraftAddResult>;
}

const focus = "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal";

/**
 * Under a finished plan (SS-70): pick how long the book is, then make its
 * pages. Once they're made, the outline shows each page's note: prompts
 * with the child's answers in them, never page text. With AI page ideas
 * (SS-234) the outline also shows the ideas in use, or the ones on offer
 * while the author decides, each with the AI helper label.
 */
export function MakePages({
  bookId,
  plan,
  made,
  onMade,
  makePages,
  ideas,
  storyDraft,
}: {
  bookId: string;
  plan: PlannerPlan;
  /**
   * The outline's length once the pages exist. Kept by the parent, so it
   * survives the child going back to a card and returning to the summary.
   */
  made: StoryPageCount | null;
  onMade: (storyPages: StoryPageCount) => void;
  makePages: (input: { bookId: string; storyPages: StoryPageCount }) => Promise<MakePagesResult>;
  /** AI page ideas (SS-234): absent when there are none and none can be asked for. */
  ideas?: PageIdeasControls;
  /** AI drafts of the empty pages (SS-238), for the parent of a parent-written book: absent for everyone else. */
  storyDraft?: StoryDraftControls;
}) {
  const [length, setLength] = useState<StoryPageCount>(16);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");

  if (made !== null) {
    const shownIdeas = ideas?.view.offered?.ideas ?? ideas?.view.chosen;
    const outline = planToOutline(plan, made).map((page) => ({ ...page, ...pageNote(page, shownIdeas) }));
    return (
      <section aria-labelledby="outline-h" className="flex flex-col gap-3 rounded-[28px] bg-white p-6">
        <h2 id="outline-h" className="font-story text-[26px] font-semibold">
          Your {made} pages are ready
        </h2>
        {storyDraft ? (
          <StoryDraft bookId={bookId} view={storyDraft.view} ask={storyDraft.ask} add={storyDraft.add} />
        ) : (
          <Link
            href={`/books/${encodeURIComponent(bookId)}/pages/1`}
            className={`inline-flex min-h-[60px] items-center self-start rounded-[18px] bg-teal px-6 text-[18px] font-bold text-white ${focus}`}
          >
            Start writing
          </Link>
        )}
        {ideas ? <PageIdeas bookId={bookId} view={ideas.view} onChange={ideas.onChange} ask={ideas.ask} choose={ideas.choose} /> : null}
        <ol aria-label="Page outline" className="grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2">
          {outline.map((page) => (
            <li key={page.position}>
              <Link
                href={`/books/${encodeURIComponent(bookId)}/pages/${page.position + 1}`}
                className={`flex min-h-12 gap-3 rounded-[16px] bg-paper p-3 text-ink no-underline ${focus}`}
              >
                <span className="w-16 shrink-0 text-[15px] font-bold text-ink-muted">Page {page.position + 1}</span>
                <span className="flex flex-col gap-1">
                  {page.startsBeat ? <span className="text-[13px] font-bold text-teal">{page.label}</span> : null}
                  {page.note !== null ? <span className="text-[17px] break-words">{page.note}</span> : null}
                  {ideas && page.idea !== null ? (
                    <>
                      <span className="text-[17px] break-words">{page.idea}</span>
                      <AiHelperLabel label={ideas.view.label} />
                    </>
                  ) : null}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      </section>
    );
  }

  const make = async () => {
    setState("busy");
    try {
      const result = await makePages({ bookId, storyPages: length });
      if (result.ok) {
        setState("idle");
        onMade(length);
        return;
      }
    } catch (error) {
      noteActionError(error);
      // Shown below; the child can try again.
    }
    setState("failed");
  };

  return (
    <section aria-labelledby="length-h" className="flex flex-col gap-4 rounded-[28px] bg-white p-6">
      <h2 id="length-h" className="font-story text-[26px] font-semibold">
        How long is your book?
      </h2>
      <div role="group" aria-labelledby="length-h" className="grid grid-cols-3 gap-3">
        {storyPageCounts.map((count) => (
          <button
            key={count}
            type="button"
            aria-pressed={length === count}
            onClick={() => setLength(count)}
            className={`flex min-h-[96px] flex-col items-center justify-center gap-1 rounded-[22px] border-[3px] text-[17px] font-bold ${
              length === count ? "border-teal bg-teal-soft" : "border-line bg-paper"
            } ${focus}`}
          >
            <span aria-hidden="true" className="text-[32px]">
              {lengths[count].picture}
            </span>
            {lengths[count].name}: {count} pages
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={() => void make()}
        disabled={state === "busy"}
        className={`min-h-[60px] self-start rounded-[18px] bg-teal px-6 text-[18px] font-bold text-white disabled:opacity-60 ${focus}`}
      >
        {state === "busy" ? "Making your pages…" : "Make my pages"}
      </button>
      {state === "failed" ? (
        <p role="status" className="text-[16px] font-bold text-error">
          Your pages couldn&apos;t be made. Try again, or ask a grown-up.
        </p>
      ) : null}
    </section>
  );
}
