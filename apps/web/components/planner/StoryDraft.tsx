"use client";

import Link from "next/link";
import { useState } from "react";
import { AiDemoNotice } from "@/components/ai/AiDemoNotice";
import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import type { AiLabelView } from "@/components/ai/types";
import type { StoryDraftView } from "@/lib/storyDraft/types";
import { PickedMark } from "./PickedMark";
import { stillEmptyText, storyDraftFailureText, type StoryDraftState } from "./useStoryDraft";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";
const button = `inline-flex min-h-[60px] items-center justify-center rounded-[18px] border-2 border-ai bg-white px-6 text-[18px] font-bold text-ink no-underline disabled:opacity-60 ${focus}`;

type Way = "myself" | "ai";

// The way each book's author picked, kept while they move around the app in
// this tab, so the choice still shows when they come back from a page.
const pickedWays = new Map<string, Way>();

/**
 * How the author fills the book's pages (SS-238, SS-240; product plan §3.3b):
 * write them, or have AI write first words onto every page that has none yet.
 * Neither is picked for them, their pick stays marked, and each says what it
 * does before anything starts (SS-244). The words go straight onto the pages,
 * where the author reads and changes them (SS-247). Words already on a page
 * always stay. The server decides who sees it.
 */
export function StoryDraft({
  bookId,
  view,
  state,
  onWrite,
  onPick,
  ready,
  step,
  demoNotice = true,
  startHref,
}: {
  bookId: string;
  view: StoryDraftView;
  /** Where the writing is (`useStoryDraft`): it can also start from the page ideas above. */
  state: StoryDraftState;
  onWrite: () => void;
  /** Told when the author picks a way, so an old failure goes away. */
  onPick: () => void;
  /** Whether the plan has enough story for a draft (`canStartDraft`). */
  ready: boolean;
  /** This section's place on the page, such as "Step 2". */
  step?: string;
  /** False when another section on the page already shows the demo notice. */
  demoNotice?: boolean;
  /** Where on the page to add more story: the storylines, or the plot board. */
  startHref: string;
}) {
  const [picked, setPicked] = useState<Way | null>(() => pickedWays.get(bookId) ?? null);
  const pick = (next: Way) => {
    pickedWays.set(bookId, next);
    setPicked(next);
    onPick();
  };
  const firstPage = `/books/${encodeURIComponent(bookId)}/pages/1`;

  if (state.kind === "written") {
    return (
      <section aria-labelledby="story-draft-h" className="flex flex-col items-start gap-3 rounded-[22px] bg-ai-soft p-4 text-ink">
        <h3 id="story-draft-h" className="text-[20px] font-semibold">
          {state.count === 1 ? "1 page has its first words" : `${state.count} pages have their first words`}
        </h3>
        <AiHelperLabel label={view.label} />
        <p role="status" className="text-[17px]">
          Read them through and change anything you like. Open any page to write more, get a new version of it, or undo its AI words.
        </p>
        {state.missing.length > 0 ? <p className="text-[17px]">{stillEmptyText(state.missing)}</p> : null}
        <Link href={firstPage} className={button}>
          Read from page 1
        </Link>
      </section>
    );
  }

  const busy = state.kind === "writing";
  const failure = state.kind === "idle" ? state.failure : null;
  // Started from the page ideas: that was the pick.
  const way = busy || failure ? "ai" : picked;
  return (
    <section aria-labelledby="story-draft-h" className="flex flex-col gap-3 rounded-[22px] bg-ai-soft p-4 text-ink">
      {view.demo && demoNotice ? <AiDemoNotice /> : null}
      <div>
        {step ? <p className="text-[15px] font-bold text-ink-muted">{step}</p> : null}
        <h3 id="story-draft-h" className="text-[20px] font-semibold">
          How do you want to write the words?
        </h3>
      </div>
      <p className="text-[17px]">These are the words people read in your book. Pick a way to start. You can change every page later, and mix the two.</p>
      <div role="group" aria-labelledby="story-draft-h" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <WayCard name="Write it myself" about="Every page starts empty, and you write all the words." on={way === "myself"} disabled={busy} onPick={() => pick("myself")} />
        <WayCard
          name="Draft it with AI"
          about="A computer helper writes first words onto every empty page. You can change all of them."
          label={view.label}
          on={way === "ai"}
          disabled={busy}
          onPick={() => pick("ai")}
        />
      </div>
      {way === "myself" ? (
        <Link href={firstPage} className={`${button} self-start`}>
          Start writing on page 1
        </Link>
      ) : null}
      {way === "ai" && !ready ? (
        <div className="flex flex-col items-start gap-3">
          <p className="text-[17px] font-bold">{storyDraftFailureText.needs_plan}</p>
          <a href={startHref} className={button}>
            Add more to my story
          </a>
        </div>
      ) : null}
      {way === "ai" && ready ? (
        <button type="button" className={`${button} self-start`} disabled={busy} onClick={onWrite}>
          {failure ? "Try again" : "Write my pages"}
        </button>
      ) : null}
      <div aria-live="polite" className="text-[17px] font-bold">
        {busy ? <p className="text-ai">Writing your pages from your story… This can take a minute.</p> : null}
        {failure && ready ? <p>{storyDraftFailureText[failure]}</p> : null}
      </div>
    </section>
  );
}

/** One way to write the book: what it does, and a tick and a border while it's the one picked. */
function WayCard({ name, about, label, on, disabled, onPick }: { name: string; about: string; label?: AiLabelView; on: boolean; disabled: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onPick}
      className={`relative flex min-h-[96px] flex-col items-start gap-1.5 rounded-[18px] border-[3px] p-4 pr-14 text-left ${on ? "border-teal bg-teal-soft" : "border-line bg-white"} ${focus}`}
    >
      <span className="flex flex-wrap items-center gap-2 text-[18px] font-bold">
        {name}
        {label ? <AiHelperLabel label={label} /> : null}
      </span>
      <span className="text-[16px]">{about}</span>
      <PickedMark on={on} className="absolute top-3 right-3" />
    </button>
  );
}
