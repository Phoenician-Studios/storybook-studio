"use client";

import { useState } from "react";
import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import type { AiLabelView } from "@/components/ai/types";
import { flushPendingSaves } from "@/lib/editor/pendingSaves";
import { noteActionError } from "@/lib/outdatedPage";
import type { StoryCoachActionResult } from "@/lib/storyCoach/types";
import { HearItButton } from "./HearItButton";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";

type State =
  | { readonly kind: "idle" }
  | { readonly kind: "asking" }
  | { readonly kind: "question"; readonly text: string; readonly label: AiLabelView }
  | { readonly kind: "needs_words" }
  | { readonly kind: "unavailable" };

/**
 * Story Coach (SS-77; editor board, "Story Coach" panel). When the child is
 * stuck they tap "Help me" and the coach asks one open question about their
 * own words. There is no text box and no chat: the only thing the child can
 * do is ask for a question, hear it, or ask for another. The coach never
 * writes on the page; the child decides what to write.
 *
 * The panel is a question icon, never a face or a name (no persona, Legal
 * Workplan §2.4, SB 243), says it is a computer helper first (interim
 * position SS-117), and labels every question "AI helper". Nothing is kept
 * between taps: each question starts only from the page's saved words.
 */
export function StoryCoachPanel({
  pageId,
  label,
  ask,
}: {
  pageId: string;
  /** The AI helper label (packages/ai `aiOutputLabel`), passed in by the server. */
  label: AiLabelView;
  ask: (input: { pageId: string }) => Promise<StoryCoachActionResult>;
}) {
  const [state, setState] = useState<State>({ kind: "idle" });

  const helpMe = async () => {
    setState({ kind: "asking" });
    try {
      // The coach reads the page's saved words: send any the editor hasn't yet.
      // If they don't land, the server would ask about older words: don't ask.
      if (!(await flushPendingSaves())) {
        setState({ kind: "unavailable" });
        return;
      }
      const result = await ask({ pageId });
      if (result.ok) setState({ kind: "question", text: result.question.text, label: result.question.label });
      else setState({ kind: result.reason === "needs_words" ? "needs_words" : "unavailable" });
    } catch (error) {
      noteActionError(error);
      setState({ kind: "unavailable" });
    }
  };

  const asking = state.kind === "asking";
  const hasQuestion = state.kind === "question";
  return (
    <section aria-labelledby="story-coach-heading" className="flex max-w-md flex-col gap-3 rounded-3xl bg-ai-soft p-4 text-ink">
      <div className="flex items-center gap-2">
        <span className="grid h-10 w-10 place-items-center rounded-xl bg-white" aria-hidden="true">
          <QuestionIcon />
        </span>
        <h2 id="story-coach-heading" className="flex-1 font-story text-[20px] font-semibold">
          Story Coach
        </h2>
        <AiHelperLabel label={label} />
      </div>
      <p className="text-[16px] text-ink">I’m a computer helper, not a person. The coach only asks. You write the story.</p>

      <div aria-live="polite" className="flex flex-col gap-3">
        {asking ? <p className="text-[17px] font-bold text-ai">Thinking of a question…</p> : null}
        {state.kind === "question" ? (
          <div className="flex flex-col gap-2">
            <p className="font-story text-[24px] leading-snug" data-testid="story-coach-question">
              {state.text}
            </p>
            <AiHelperLabel label={state.label} kid />
          </div>
        ) : null}
        {state.kind === "needs_words" ? <p className="text-[17px]">Write a few words on your page first. Then the coach can ask you about them.</p> : null}
        {state.kind === "unavailable" ? (
          <p className="text-[17px]">The coach isn’t available right now. Keep going with your own ideas!</p>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-2">
        {state.kind === "question" ? <HearItButton text={state.text} label="Hear the question" /> : null}
        <button
          type="button"
          onClick={() => void helpMe()}
          disabled={asking}
          className={`min-h-14 flex-1 rounded-[14px] bg-white px-5 text-[18px] font-bold text-ai disabled:opacity-60 ${focus}`}
        >
          {hasQuestion ? "Ask me another" : "Help me"}
        </button>
      </div>
    </section>
  );
}

function QuestionIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#5B3FB8" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <path d="M9 9a3 3 0 1 1 5 2.2c-1 .8-2 1.3-2 2.8M12 17.5v.5" />
    </svg>
  );
}
