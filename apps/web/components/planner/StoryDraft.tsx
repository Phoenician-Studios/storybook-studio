"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AiDemoNotice } from "@/components/ai/AiDemoNotice";
import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import type { AiLabelView } from "@/components/ai/types";
import { flushPendingSaves } from "@/lib/editor/pendingSaves";
import { noteActionError } from "@/lib/outdatedPage";
import type { StoryDraftAddResult, StoryDraftAskResult, StoryDraftFailure, StoryDraftView } from "@/lib/storyDraft/types";
import { PickedMark } from "./PickedMark";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";
const button = `inline-flex min-h-[60px] items-center justify-center rounded-[18px] border-2 border-ai bg-white px-6 text-[18px] font-bold text-ink no-underline disabled:opacity-60 ${focus}`;

/** Longer than any drafted page (packages/ai `maxPageDraftLength`), with room for the author's changes. */
const maxDraftLength = 1500;

const failureText: Readonly<Record<StoryDraftFailure, string>> = {
  signed_out: "Sign in again to get a draft.",
  all_written: "Every page already has words. Open a page to change it or to get a new version of it.",
  needs_plan: "There isn’t enough story for a draft yet. Pick a storyline or add at least three cards to your plot board.",
  too_long: "Your plan and pages have too many words for a draft to start from. You can still write the pages yourself.",
  personal_details: "Drafts don’t start from words with personal details (like a phone number, address or school). Take them out of your plan or pages and try again.",
  safety_wording: "Some wording in your plan or pages is on our safety list, so a draft can’t start from it. Harmless story lines can be caught too. Your words are unchanged.",
  check_words: "The helper can’t read these words. There might be a phone number, an address or a word on our safety list. Nothing changed.",
  no_draft: "No draft came back this time. You can try again.",
  unavailable: "Drafts aren’t available right now. Your pages are unchanged.",
};

type Way = "myself" | "ai";

// The way each book's author picked, kept while they move around the app in
// this tab, so the choice still shows when they come back from a page.
const pickedWays = new Map<string, Way>();

interface DraftPage {
  readonly pageId: string;
  readonly number: number;
  readonly words: string;
  readonly keep: boolean;
}

type State =
  | { readonly kind: "choosing"; readonly failure: StoryDraftFailure | null }
  | { readonly kind: "asking" }
  | { readonly kind: "reviewing"; readonly pages: readonly DraftPage[]; readonly missing: readonly number[]; readonly label: AiLabelView; readonly failed: boolean; readonly added: number }
  | { readonly kind: "adding"; readonly done: number; readonly total: number }
  | { readonly kind: "added"; readonly count: number };

const pageList = (numbers: readonly number[]) => `${numbers.length === 1 ? "page" : "pages"} ${numbers.join(", ")}`;

/**
 * How the author fills the book's pages (SS-238, SS-240; product plan §3.3b):
 * write them, or have AI draft every page that has no words yet. Neither is
 * picked for them, their pick stays marked, and each says what it does before
 * anything starts (SS-244). The two mix page by page. A draft is shown page by
 * page with the "AI helper" label; the author changes any page, leaves out
 * the ones they don't want, and only their tap adds the rest. Words already
 * on a page always stay. The server decides who sees it.
 */
export function StoryDraft({
  bookId,
  view,
  ask,
  add,
  ready,
  step,
  demoNotice = true,
  startHref,
  onReviewing,
}: {
  bookId: string;
  view: StoryDraftView;
  ask: (input: { bookId: string }) => Promise<StoryDraftAskResult>;
  add: (input: { pageId: string; text: string }) => Promise<StoryDraftAddResult>;
  /** Whether the plan has enough story for a draft (`canStartDraft`). */
  ready: boolean;
  /** This section's place on the page, such as "Step 2". */
  step?: string;
  /** False when another section on the page already shows the demo notice. */
  demoNotice?: boolean;
  /** Where on the page to add more story: the storylines, or the plot board. */
  startHref: string;
  /** Told while a draft is on screen that isn't in the book yet. */
  onReviewing?: (reviewing: boolean) => void;
}) {
  const [state, setState] = useState<State>({ kind: "choosing", failure: null });
  const [way, setWay] = useState<Way | null>(() => pickedWays.get(bookId) ?? null);
  const pick = (next: Way) => {
    pickedWays.set(bookId, next);
    setWay(next);
    setState({ kind: "choosing", failure: null });
  };
  const firstPage = `/books/${encodeURIComponent(bookId)}/pages/1`;

  // A draft is only on this screen until it's added: ask before the tab closes on one.
  const unsaved = state.kind === "reviewing" || state.kind === "adding";
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);
  useEffect(() => {
    onReviewing?.(unsaved);
    return () => onReviewing?.(false);
  }, [unsaved, onReviewing]);

  const getDraft = async () => {
    setState({ kind: "asking" });
    try {
      // The draft starts from the saved plan: send any answer still waiting first.
      const result: StoryDraftAskResult = (await flushPendingSaves()) ? await ask({ bookId }) : { ok: false, reason: "unavailable" };
      if (result.ok) setState({ kind: "reviewing", pages: result.pages.map((page) => ({ ...page, keep: true })), missing: result.missing, label: result.label, failed: false, added: 0 });
      else setState({ kind: "choosing", failure: result.reason });
    } catch (error) {
      noteActionError(error);
      setState({ kind: "choosing", failure: "unavailable" });
    }
  };

  const addKept = async (review: Extract<State, { kind: "reviewing" }>) => {
    const kept = review.pages.filter((page) => page.keep && page.words.trim() !== "");
    let count = review.added;
    for (const [i, page] of kept.entries()) {
      setState({ kind: "adding", done: i, total: kept.length });
      let ok = false;
      try {
        const result = await add({ pageId: page.pageId, text: page.words.trim() });
        ok = result.ok;
        if (result.ok && result.added) count++;
      } catch (error) {
        noteActionError(error);
      }
      if (!ok) {
        // The pages already added are done; the rest stay here, as the author left them.
        const done = new Set(kept.slice(0, i).map((p) => p.pageId));
        setState({ ...review, pages: review.pages.filter((p) => !done.has(p.pageId)), failed: true, added: count });
        return;
      }
    }
    setState({ kind: "added", count });
  };

  if (state.kind === "added") {
    return (
      <section aria-labelledby="story-draft-h" className="flex flex-col items-start gap-3 rounded-[22px] bg-ai-soft p-4 text-ink">
        <h3 id="story-draft-h" className="text-[20px] font-semibold">
          {state.count === 1 ? "1 page has its first words" : `${state.count} pages have their first words`}
        </h3>
        <p role="status" className="text-[17px]">
          Open any page to change it, write more, or get a new version of it.
        </p>
        <Link href={firstPage} className={button}>
          Read from page 1
        </Link>
      </section>
    );
  }

  if (state.kind === "reviewing") {
    const change = (pageId: string, to: Partial<Pick<DraftPage, "words" | "keep">>) => setState({ ...state, pages: state.pages.map((page) => (page.pageId === pageId ? { ...page, ...to } : page)) });
    const kept = state.pages.filter((page) => page.keep && page.words.trim() !== "").length;
    return (
      <section aria-labelledby="story-draft-h" className="flex flex-col gap-3 rounded-[22px] bg-ai-soft p-4 text-ink">
        {view.demo && demoNotice ? <AiDemoNotice /> : null}
        <div className="flex flex-wrap items-start gap-3">
          <h3 id="story-draft-h" className="flex-1 text-[20px] font-semibold">
            Read your draft
          </h3>
          <AiHelperLabel label={state.label} />
        </div>
        <p className="text-[17px]">Change any page, and untick the ones you’d rather write yourself. Nothing is in your book until you add it.</p>
        {state.missing.length > 0 ? <p className="text-[17px]">There’s no draft for {pageList(state.missing)}. You can write it yourself, or get a draft on the page.</p> : null}
        <ol aria-label="Drafted pages" className="grid list-none grid-cols-1 gap-3 p-0 md:grid-cols-2">
          {state.pages.map((page) => (
            <li key={page.pageId} className="flex flex-col gap-2 rounded-2xl bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={`draft-${page.pageId}`} className="text-[16px] font-bold">
                  Page {page.number}
                </label>
                <label className="flex min-h-12 cursor-pointer items-center gap-2 text-[16px]">
                  <input
                    type="checkbox"
                    checked={page.keep}
                    onChange={(e) => change(page.pageId, { keep: e.target.checked })}
                    aria-label={`Use the draft for page ${page.number}`}
                    className={`size-6 accent-ai ${focus}`}
                  />
                  Use this
                </label>
              </div>
              <textarea
                id={`draft-${page.pageId}`}
                value={page.words}
                maxLength={maxDraftLength}
                rows={4}
                onChange={(e) => change(page.pageId, { words: e.target.value })}
                className={`rounded-[14px] border-2 border-sand bg-white p-3 font-story text-[18px] ${page.keep ? "" : "opacity-60"} ${focus}`}
              />
            </li>
          ))}
        </ol>
        {state.failed ? (
          <p role="alert" className="text-[17px] font-bold">
            Some pages couldn’t be added. They’re still here, so you can try again.
          </p>
        ) : null}
        <div className="flex flex-wrap gap-3">
          <button type="button" className={button} disabled={kept === 0} onClick={() => void addKept(state)}>
            {kept === 1 ? "Add 1 page to my book" : `Add ${kept} pages to my book`}
          </button>
          <button type="button" className={button} onClick={() => setState({ kind: "choosing", failure: null })}>
            Don’t use this draft
          </button>
        </div>
      </section>
    );
  }

  const busy = state.kind !== "choosing";
  const failure = state.kind === "choosing" ? state.failure : null;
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
          about="A computer helper writes first words for the empty pages. You read them, change them, and choose which to keep."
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
          <p className="text-[17px] font-bold">{failureText.needs_plan}</p>
          <a href={startHref} className={button}>
            Add more to my story
          </a>
        </div>
      ) : null}
      {way === "ai" && ready ? (
        <button type="button" className={`${button} self-start`} disabled={busy} onClick={() => void getDraft()}>
          {failure ? "Try the draft again" : "Write my draft"}
        </button>
      ) : null}
      <div aria-live="polite" className="text-[17px] font-bold">
        {state.kind === "asking" ? <p className="text-ai">Writing a draft from your story… This can take a minute.</p> : null}
        {state.kind === "adding" ? (
          <p className="text-ai">
            Adding page {state.done + 1} of {state.total}…
          </p>
        ) : null}
        {failure && ready ? <p>{failureText[failure]}</p> : null}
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
