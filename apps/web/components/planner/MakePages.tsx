"use client";

import type { StoryPageCount } from "@storybook-studio/book-layout";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { MakePagesResult } from "@/lib/planner/actions";
import { noteActionError } from "@/lib/outdatedPage";
import type { PageIdeasChoiceInput, PageIdeasResult, PageIdeasState, PageIdeasView } from "@/lib/pageIdeas/types";
import { pageNote, planToOutline } from "@/lib/planner/outline";
import type { PlannerPlan } from "@/lib/planner/plans";
import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import type { AiLabelView } from "@/components/ai/types";
import { LengthPicker } from "./LengthPicker";
import type { StoryDraftView } from "@/lib/storyDraft/types";
import { PageIdeas } from "./PageIdeas";
import { StoryDraft } from "./StoryDraft";
import { useStoryDraft, type WriteStoryDraft } from "./useStoryDraft";
import { canStartDraft } from "@/lib/storyDraft/start";

export interface PageIdeasControls {
  readonly view: PageIdeasView;
  readonly onChange: (state: PageIdeasState) => void;
  readonly ask: (input: { bookId: string }) => Promise<PageIdeasResult>;
  readonly choose: (input: PageIdeasChoiceInput) => Promise<PageIdeasResult>;
}

export interface StoryDraftControls {
  readonly view: StoryDraftView;
  readonly write: WriteStoryDraft;
  /** Where on the page to add more story when there isn't enough for a draft. */
  readonly startHref: string;
  /** Told while the pages are being written. */
  readonly onWriting?: (writing: boolean) => void;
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
  length,
  onLength,
  pickLength = true,
  makePages,
  ideas,
  storyDraft,
  cardLabel,
}: {
  bookId: string;
  plan: PlannerPlan;
  /**
   * The outline's length once the pages exist. Kept by the parent, so it
   * survives the child going back to a card and returning to the summary.
   */
  made: StoryPageCount | null;
  onMade: (storyPages: StoryPageCount) => void;
  length: StoryPageCount;
  onLength: (length: StoryPageCount) => void;
  /** False when the length is picked elsewhere on the page (with the AI storylines, SS-239). */
  pickLength?: boolean;
  makePages: (input: { bookId: string; storyPages: StoryPageCount }) => Promise<MakePagesResult>;
  /** AI page ideas (SS-234): absent when there are none and none can be asked for. */
  ideas?: PageIdeasControls;
  /** AI drafts of the empty pages (SS-238, SS-240): absent when none can be asked for. */
  storyDraft?: StoryDraftControls;
  /** The AI helper label, for notes made from an AI storyline (SS-239). */
  cardLabel?: AiLabelView;
}) {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const draft = useStoryDraft(bookId, storyDraft?.write);
  const writing = draft.state.kind === "writing";
  const onWriting = storyDraft?.onWriting;
  useEffect(() => {
    onWriting?.(writing);
    return () => onWriting?.(false);
  }, [writing, onWriting]);

  if (made !== null) {
    const shownIdeas = ideas?.view.offered?.ideas ?? ideas?.view.chosen;
    const outline = planToOutline(plan, made).map((page) => ({ ...page, ...pageNote(page, shownIdeas) }));
    return (
      <section aria-labelledby="outline-h" className="flex flex-col gap-3 rounded-[28px] bg-white p-6">
        <h2 id="outline-h" className="font-story text-[26px] font-semibold">
          Your {made} pages are ready
        </h2>
        {ideas ? <PageIdeas bookId={bookId} view={ideas.view} onChange={ideas.onChange} ask={ideas.ask} choose={ideas.choose} step={storyDraft ? "Step 1, if you like: ideas" : undefined} onTakeAndWrite={storyDraft && draft.state.kind === "idle" ? () => void draft.start() : undefined} /> : null}
        {storyDraft ? (
          <StoryDraft
            bookId={bookId}
            view={storyDraft.view}
            state={draft.state}
            onWrite={() => void draft.start()}
            onPick={draft.clearFailure}
            ready={canStartDraft(plan, made, ideas?.view.chosen)}
            step={ideas ? "Step 2: the words" : undefined}
            demoNotice={!ideas?.view.demo}
            startHref={storyDraft.startHref}
          />
        ) : (
          <Link
            href={`/books/${encodeURIComponent(bookId)}/pages/1`}
            className={`inline-flex min-h-[60px] items-center self-start rounded-[18px] bg-teal px-6 text-[18px] font-bold text-white ${focus}`}
          >
            Start writing
          </Link>
        )}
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
                  {cardLabel && page.ai && page.note !== null ? <AiHelperLabel label={cardLabel} /> : null}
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
        {pickLength ? "How long is your book?" : "Or start from a blank page"}
      </h2>
      {pickLength ? (
        <LengthPicker length={length} onLength={onLength} labelledBy="length-h" />
      ) : (
        <p className="text-[17px]">You don&apos;t need a storyline or a plot board. Start with {length} empty pages and write it your own way.</p>
      )}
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
