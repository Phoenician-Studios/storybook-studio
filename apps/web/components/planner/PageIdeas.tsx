"use client";

import { useState } from "react";
import { AiDemoNotice } from "@/components/ai/AiDemoNotice";
import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import { flushPendingSaves } from "@/lib/editor/pendingSaves";
import { noteActionError } from "@/lib/outdatedPage";
import type { PageIdeasChoiceInput, PageIdeasFailure, PageIdeasResult, PageIdeasState, PageIdeasView } from "@/lib/pageIdeas/types";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";
const button = `min-h-[60px] rounded-[18px] bg-white px-6 text-[18px] font-bold text-ai disabled:opacity-60 ${focus}`;

const failureText: Readonly<Record<PageIdeasFailure, string>> = {
  signed_out: "Sign in again to get page ideas.",
  needs_plan: "Add a few more cards to your plan first. Ideas start from your story.",
  too_long: "Your plan has too many words for the helper to read. Your pages are ready to write without it.",
  check_words: "The helper can’t read this plan. It might have a phone number, an address or a word on our safety list. Your plan is unchanged.",
  no_ideas: "No ideas came back this time. You can try again.",
  unavailable: "Page ideas aren’t available right now. Your plan is unchanged.",
};

/**
 * AI page ideas in the planner (SS-234; product plan §3.1 and §3.3b): ask
 * for one idea per page from the author's own plan, look at them in the
 * outline below, then use them or keep their own plan. Both answers look the
 * same and neither is picked for them. Ideas are notes, never page text.
 */
export function PageIdeas({
  bookId,
  view,
  onChange,
  ask,
  choose,
  step,
}: {
  bookId: string;
  view: PageIdeasView;
  onChange: (state: PageIdeasState) => void;
  ask: (input: { bookId: string }) => Promise<PageIdeasResult>;
  choose: (input: PageIdeasChoiceInput) => Promise<PageIdeasResult>;
  /** This section's place on the page, such as "Step 1". */
  step?: string;
}) {
  const [busy, setBusy] = useState<"asking" | "choosing" | null>(null);
  const [failure, setFailure] = useState<PageIdeasFailure | null>(null);

  const run = async (kind: "asking" | "choosing", call: () => Promise<PageIdeasResult>) => {
    setBusy(kind);
    setFailure(null);
    try {
      const result = await call();
      if (result.ok) onChange({ offered: result.offered, chosen: result.chosen });
      else setFailure(result.reason);
    } catch (error) {
      noteActionError(error);
      setFailure("unavailable");
    }
    setBusy(null);
  };

  // Ideas start from the saved plan: send any answer still waiting first.
  const askNow = () => run("asking", async () => ((await flushPendingSaves()) ? ask({ bookId }) : { ok: false, reason: "unavailable" }));
  const { offered, chosen } = view;

  return (
    <section aria-labelledby="page-ideas-h" className="flex flex-col gap-3 rounded-[22px] bg-ai-soft p-4 text-ink">
      {view.demo ? <AiDemoNotice /> : null}
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1">
          {step ? <p className="text-[15px] font-bold text-ink-muted">{step}</p> : null}
          <h3 id="page-ideas-h" className="text-[20px] font-semibold">
            {offered ? "Do you want these ideas?" : chosen ? "Your pages have ideas" : "Want an idea for each page?"}
          </h3>
        </div>
        <AiHelperLabel label={view.label} kid />
      </div>
      <p className="text-[17px]">
        {offered
          ? "Look at the ideas on the pages below. Use them, or keep your own plan. It’s your story."
          : chosen
            ? "Ideas are notes that help you while you write. They show next to each page here, and are never printed in your book."
            : "A computer helper reads your plan and thinks of one idea for each page. Ideas are notes that help you while you write, and are never printed in your book."}
      </p>
      <div className="flex flex-wrap gap-3">
        {offered ? (
          <>
            <button type="button" className={button} disabled={busy !== null} onClick={() => void run("choosing", () => choose({ bookId, choice: "use", offerId: offered.id }))}>
              Use these ideas
            </button>
            <button type="button" className={button} disabled={busy !== null} onClick={() => void run("choosing", () => choose({ bookId, choice: "keep_mine" }))}>
              {chosen ? "Keep what I had" : "Keep my own plan"}
            </button>
          </>
        ) : (
          <>
            {view.canAsk ? (
              <button type="button" className={button} disabled={busy !== null} onClick={() => void askNow()}>
                {chosen ? "Get new ideas" : "Get page ideas"}
              </button>
            ) : null}
            {chosen ? (
              <button type="button" className={button} disabled={busy !== null} onClick={() => void run("choosing", () => choose({ bookId, choice: "remove" }))}>
                Go back to my own plan
              </button>
            ) : null}
          </>
        )}
      </div>
      <div aria-live="polite" className="text-[17px] font-bold">
        {busy === "asking" ? <p className="text-ai">Reading your plan… This can take half a minute.</p> : null}
        {failure ? <p>{failureText[failure]}</p> : null}
      </div>
    </section>
  );
}
