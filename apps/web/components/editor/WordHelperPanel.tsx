"use client";

import { useRef, useState } from "react";
import { AiHelperLabel, SparkleIcon } from "@/components/ai/AiHelperLabel";
import type { AiLabelView } from "@/components/ai/types";
import { flushPendingSaves } from "@/lib/editor/pendingSaves";
import { noteActionError } from "@/lib/outdatedPage";
import type { AcceptWordSuggestionResult, WordHelperActionResult, WordHelperKindChoice, WordSuggestionView } from "@/lib/wordHelper/types";
import { HearItButton } from "./HearItButton";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";

/** Where one offer stands. `open` is the only state with buttons. */
type OfferStatus = "open" | "using" | "used" | "kept" | "not_logged" | "not_changed";

interface Offer extends WordSuggestionView {
  readonly status: OfferStatus;
}

type State =
  | { readonly kind: "idle" }
  | { readonly kind: "asking" }
  | { readonly kind: "offers"; readonly help: WordHelperKindChoice; readonly offers: readonly Offer[]; readonly label: AiLabelView }
  | { readonly kind: "none"; readonly text: string; readonly label: AiLabelView }
  | { readonly kind: "needs_words" }
  | { readonly kind: "unavailable" };

/** The sentence shown, and read aloud, for one offer. Our own words around the child's word and the suggestion. */
export function offerSentence(help: WordHelperKindChoice, offer: WordSuggestionView): string {
  return help === "spelling" ? `Storybooks usually spell ${offer.from} like this: ${offer.to}.` : `Instead of ${offer.from}, you could try ${offer.to}.`;
}

/**
 * The word helper (SS-78; editor board, "Word helper"). The child taps
 * "Check my spelling" or "Find a stronger word" and gets up to three offers,
 * each one word for a word they already wrote. Nothing is applied: every
 * offer has its own "Use" and "Keep mine", and a word changes only when the
 * child taps "Use" on it. That tap is logged in the book's AI-use log first
 * (`accept`); only then does the editor swap the word (`onUse`), as an
 * ordinary edit the child can undo.
 *
 * There is no text box and no chat. The panel says it is a computer helper
 * first, labels every offer "AI helper", uses the violet AI styling and a
 * sparkle (never a face or a name), and keeps nothing between taps.
 */
export function WordHelperPanel({
  pageId,
  label,
  ask,
  accept,
  onUse,
}: {
  pageId: string;
  /** The AI helper label (packages/ai `aiOutputLabel`), passed in by the server. */
  label: AiLabelView;
  ask: (input: { pageId: string; kind: WordHelperKindChoice }) => Promise<WordHelperActionResult>;
  /** Logs the tap on "Use" in the book's AI-use log. The word changes only after it says ok. */
  accept: (input: { pageId: string }) => Promise<AcceptWordSuggestionResult>;
  /** Swaps the word in the open editor; false when nothing changed (the word is gone, or the new one doesn't fit). */
  onUse: (from: string, to: string) => boolean;
}) {
  const [state, setState] = useState<State>({ kind: "idle" });
  // One tap at a time: a second "Use" waits for the first to be logged.
  const busy = useRef(false);

  const help = async (kind: WordHelperKindChoice) => {
    setState({ kind: "asking" });
    try {
      // The helper reads the page's saved words: send any the editor hasn't yet.
      // If they don't land, the server would look at older words: don't ask.
      if (!(await flushPendingSaves())) {
        setState({ kind: "unavailable" });
        return;
      }
      const result = await ask({ pageId, kind });
      if (!result.ok) setState({ kind: result.reason === "needs_words" ? "needs_words" : "unavailable" });
      else if (result.kind === "none") setState({ kind: "none", text: result.text, label: result.label });
      else setState({ kind: "offers", help: kind, offers: result.suggestions.map((s) => ({ ...s, status: "open" })), label: result.label });
    } catch (error) {
      noteActionError(error);
      setState({ kind: "unavailable" });
    }
  };

  const setOffer = (from: string, status: OfferStatus) =>
    setState((current) => (current.kind === "offers" ? { ...current, offers: current.offers.map((o) => (o.from === from ? { ...o, status } : o)) } : current));

  const use = async (offer: Offer) => {
    if (busy.current || offer.status !== "open") return;
    busy.current = true;
    setOffer(offer.from, "using");
    try {
      const logged = await accept({ pageId });
      if (!logged.ok) setOffer(offer.from, "not_logged");
      else setOffer(offer.from, onUse(offer.from, offer.to) ? "used" : "not_changed");
    } catch (error) {
      noteActionError(error);
      setOffer(offer.from, "not_logged");
    } finally {
      busy.current = false;
    }
  };

  const asking = state.kind === "asking";
  return (
    <section aria-labelledby="word-helper-heading" className="flex flex-col gap-3 rounded-3xl border-2 border-ai-soft bg-white p-4 text-ink">
      <div className="flex items-center gap-2">
        <span className="grid h-10 w-10 place-items-center rounded-xl bg-ai-soft text-ai" aria-hidden="true">
          <SparkleIcon size={24} />
        </span>
        <h2 id="word-helper-heading" className="flex-1 font-story text-[20px] font-semibold">
          Word helper
        </h2>
        <AiHelperLabel label={label} />
      </div>
      <p className="text-[16px] text-ink">I’m a computer helper, not a person. I only suggest words. You choose, and your words stay yours.</p>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => void help("spelling")} disabled={asking} className={`inline-flex min-h-14 flex-1 basis-[230px] items-center justify-center gap-2 rounded-[14px] bg-ai-soft px-4 text-[18px] font-bold text-ai disabled:opacity-60 ${focus}`}>
          <CheckIcon />
          Check my spelling
        </button>
        <button type="button" onClick={() => void help("stronger")} disabled={asking} className={`inline-flex min-h-14 flex-1 basis-[230px] items-center justify-center gap-2 rounded-[14px] bg-ai-soft px-4 text-[18px] font-bold text-ai disabled:opacity-60 ${focus}`}>
          <StrongIcon />
          Find a stronger word
        </button>
      </div>

      <div aria-live="polite" className="flex flex-col gap-3">
        {asking ? <p className="text-[17px] font-bold text-ai">Looking at your words…</p> : null}
        {state.kind === "offers" ? (
          <>
            <AiHelperLabel label={state.label} kid />
            <ul className="flex flex-col gap-3">
              {state.offers.map((offer) => (
                <li key={offer.from} data-testid="word-offer" className="flex flex-col gap-2 rounded-[20px] border-2 border-ai-soft p-3">
                  <p className="text-[17px] leading-snug">
                    {state.help === "spelling" ? (
                      <>
                        Storybooks usually spell <b className="font-story text-[20px]">{offer.from}</b> like this: <b className="font-story text-[20px]">{offer.to}</b>.
                      </>
                    ) : (
                      <>
                        Instead of <b className="font-story text-[20px]">{offer.from}</b>, you could try <b className="font-story text-[20px]">{offer.to}</b>.
                      </>
                    )}
                  </p>
                  {offer.status === "open" || offer.status === "using" ? (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void use(offer)}
                        disabled={offer.status === "using"}
                        className="min-h-[52px] flex-1 whitespace-nowrap rounded-[14px] bg-teal px-3 text-[16px] font-bold text-white disabled:opacity-60 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink"
                      >
                        Use “{offer.to}”
                      </button>
                      <button
                        type="button"
                        onClick={() => setOffer(offer.from, "kept")}
                        disabled={offer.status === "using"}
                        className="min-h-[52px] flex-1 rounded-[14px] border-2 border-sand bg-white px-3 text-[16px] font-bold text-ink disabled:opacity-60 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal"
                      >
                        Keep mine
                      </button>
                      <HearItButton text={offerSentence(state.help, offer)} />
                    </div>
                  ) : (
                    <p className="text-[16px] font-bold">
                      {offer.status === "used" ? `You changed it to “${offer.to}”.` : null}
                      {offer.status === "kept" ? `You kept “${offer.from}”.` : null}
                      {offer.status === "not_logged" ? "The helper can’t do that right now. Your words are the same." : null}
                      {offer.status === "not_changed" ? "That word can’t go on the page right now. Your words are the same." : null}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {state.kind === "none" ? (
          <div className="flex flex-col gap-2">
            <p className="text-[17px]">{state.text}</p>
            <AiHelperLabel label={state.label} kid />
          </div>
        ) : null}
        {state.kind === "needs_words" ? <p className="text-[17px]">Write a few words on your page first. Then the helper can look at them.</p> : null}
        {state.kind === "unavailable" ? <p className="text-[17px]">The word helper isn’t available right now. Your own words are great!</p> : null}
      </div>
    </section>
  );
}

function CheckIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 12.5l5 5L20 6.5" />
    </svg>
  );
}

function StrongIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.3 6L12 16.4 6.6 19.4l1.3-6L3.4 9.3l6-.7z" />
    </svg>
  );
}
