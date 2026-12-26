"use client";

import { useEffect, useRef, useState } from "react";
import type { StoryPageCount } from "@storybook-studio/book-layout";
import { flushPendingSaves, registerPendingSave } from "@/lib/editor/pendingSaves";
import { askPageIdeasAction, choosePageIdeasAction, loadPageIdeasAction } from "@/lib/pageIdeas/actions";
import type { PageIdeasChoiceInput, PageIdeasResult, PageIdeasView } from "@/lib/pageIdeas/types";
import type { SaveState } from "@/lib/editor/saveState";
import { noteActionError } from "@/lib/outdatedPage";
import { makeOutlinePagesAction, saveStoryPlanAction, type MakePagesResult, type SavePlanResult } from "@/lib/planner/actions";
import { hasBasics } from "@/lib/planner/parent-plan";
import type { PlannerPlan } from "@/lib/planner/plans";
import { askStorylinesAction } from "@/lib/storylines/actions";
import type { StorylinesResult, StorylinesView } from "@/lib/storylines/types";
import { addStoryDraftPageAction, askStoryDraftAction, loadStoryDraftAction } from "@/lib/storyDraft/actions";
import type { StoryDraftAddResult, StoryDraftAskResult, StoryDraftView } from "@/lib/storyDraft/types";
import { SaveBar } from "@/components/ui/SaveBar";
import { ExplorerPlanner } from "./ExplorerPlanner";
import { JuniorPlanner } from "./JuniorPlanner";
import { MakePages } from "./MakePages";

/** How long typing pauses before the plan is saved. Taps save at the same pace. */
export const SAVE_DELAY_MS = 700;

interface SaveQueue {
  pending: PlannerPlan | null;
  running: boolean;
  /** Whether the last save failed. */
  failed: boolean;
  /** The plan whose save failed: only on screen, sent again when the author moves on. */
  unsaved: PlannerPlan | null;
  /** Told once nothing is waiting or running. */
  idle: ((ok: boolean) => void)[];
}

/** Save the latest waiting plan, one save at a time, until nothing is waiting. */
async function flushQueue(queue: SaveQueue, saveOne: (plan: PlannerPlan) => Promise<SavePlanResult>, report: (state: SaveState) => void) {
  if (queue.running) return;
  queue.running = true;
  while (queue.pending) {
    const plan = queue.pending;
    queue.pending = null;
    report("saving");
    let ok = false;
    try {
      ok = (await saveOne(plan)).ok;
    } catch (error) {
      noteActionError(error);
      ok = false;
    }
    queue.failed = !ok;
    queue.unsaved = ok ? null : plan;
    report(queue.pending ? "saving" : ok ? "saved" : "failed");
  }
  queue.running = false;
  for (const done of queue.idle.splice(0)) done(!queue.failed);
}

/**
 * The planner for one book: answers are saved as the child goes (SS-67).
 * Saves run one at a time, always with the latest plan, so an older save
 * never lands after a newer one.
 */
export function SavedPlanner({
  bookId,
  initialPlan,
  pageCount = null,
  save = saveStoryPlanAction,
  makePages = makeOutlinePagesAction,
  pageIdeas,
  loadIdeas = loadPageIdeasAction,
  askIdeas = askPageIdeasAction,
  chooseIdeas = choosePageIdeasAction,
  storylines,
  askForStorylines = askStorylinesAction,
  storyDraft,
  loadDraft = loadStoryDraftAction,
  askDraft = askStoryDraftAction,
  addDraft = addStoryDraftPageAction,
}: {
  bookId: string;
  initialPlan: PlannerPlan;
  /** The outline's length once the book's pages are made (SS-70). */
  pageCount?: StoryPageCount | null;
  /** Tests pass fakes. */
  save?: (input: { bookId: string; plan: PlannerPlan }) => Promise<SavePlanResult>;
  makePages?: (input: { bookId: string; storyPages: StoryPageCount }) => Promise<MakePagesResult>;
  /** AI page ideas (SS-234), for a book whose pages exist. */
  pageIdeas?: PageIdeasView;
  loadIdeas?: (input: { bookId: string }) => Promise<PageIdeasView | null>;
  askIdeas?: (input: { bookId: string }) => Promise<PageIdeasResult>;
  chooseIdeas?: (input: PageIdeasChoiceInput) => Promise<PageIdeasResult>;
  /** AI storylines (SS-239), on the boards. */
  storylines?: StorylinesView;
  askForStorylines?: (input: { bookId: string }) => Promise<StorylinesResult>;
  /** AI drafts of the empty pages (SS-238, SS-240), for a book whose pages exist. */
  storyDraft?: StoryDraftView;
  loadDraft?: (input: { bookId: string }) => Promise<StoryDraftView | null>;
  askDraft?: (input: { bookId: string }) => Promise<StoryDraftAskResult>;
  addDraft?: (input: { pageId: string; text: string }) => Promise<StoryDraftAddResult>;
}) {
  const [state, setState] = useState<SaveState>("saved");
  const [made, setMade] = useState<StoryPageCount | null>(pageCount);
  const [length, setLength] = useState<StoryPageCount>(16);
  const [ideas, setIdeas] = useState<PageIdeasView | null>(pageIdeas ?? null);

  // A draft on screen that isn't in the book yet: moving on would lose it.
  const [reviewing, setReviewing] = useState(false);
  const [draft, setDraft] = useState<StoryDraftView | null>(storyDraft ?? null);

  function onMade(storyPages: StoryPageCount) {
    setMade(storyPages);
    // The pages exist now, so AI page ideas and drafts may be on offer. Without an answer the outline shows as it is.
    loadIdeas({ bookId }).then(setIdeas, noteActionError);
    loadDraft({ bookId }).then(setDraft, noteActionError);
  }

  /**
   * Ask for storylines (SS-239). They start from the saved plan, so any answer
   * still waiting is sent first; and the call is logged on the book's first
   * page, so a book without pages gets them now, at the length picked.
   */
  const askStorylines = async (): Promise<StorylinesResult> => {
    if (!(await flushPendingSaves())) return { ok: false, reason: "unavailable" };
    if (made === null) {
      if (!(await makePages({ bookId, storyPages: length })).ok) return { ok: false, reason: "unavailable" };
      onMade(length);
    }
    return askForStorylines({ bookId });
  };

  const makePagesFor = (plan: PlannerPlan) => (
    <MakePages
      bookId={bookId}
      plan={plan}
      made={made}
      onMade={onMade}
      length={length}
      onLength={setLength}
      // The storylines section asks for the length instead, but only once it has the basics.
      pickLength={!(storylines?.canAsk && plan.structure !== "junior_spine" && hasBasics(plan))}
      cardLabel={storylines?.label}
      makePages={makePages}
      ideas={ideas ? { view: ideas, onChange: (state) => setIdeas({ ...ideas, ...state }), ask: askIdeas, choose: chooseIdeas } : undefined}
      storyDraft={draft ? { view: draft, ask: askDraft, add: addDraft, startHref: storylines?.canAsk && plan.structure !== "junior_spine" ? "#storylines-h" : "#board-h", onReviewing: setReviewing } : undefined}
    />
  );
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const queue = useRef<SaveQueue>({ pending: null, running: false, failed: false, unsaved: null, idle: [] });
  const flush = () => flushQueue(queue.current, (plan) => save({ bookId, plan }), setState);

  function onPlanChange(plan: PlannerPlan) {
    queue.current.pending = plan;
    setState("saving");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), SAVE_DELAY_MS);
  }

  // Leaving the page. React's unmount doesn't run when the tab closes or
  // reloads, so the browser's own page events send what's waiting at once
  // (the tab going to the background, or the page being left), and the
  // browser asks before closing while a save is still waiting or running.
  useEffect(() => {
    const waiting = queue.current;
    // While the planner is on screen the result shows as usual; after it
    // unmounts there's nothing left to report to.
    const sendNow = (report: (state: SaveState) => void) => {
      if (timer.current) clearTimeout(timer.current);
      void flushQueue(waiting, (plan) => save({ bookId, plan }), report);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") sendNow(setState);
    };
    const onPageHide = () => sendNow(setState);
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (waiting.pending === null && !waiting.running) return;
      sendNow(setState);
      event.preventDefault();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    // Going home waits for the answers to land, so the home shows them (SS-218).
    const unregister = registerPendingSave(() => {
      // A plan whose save failed goes again: trying again needs no other change.
      if (!waiting.running) waiting.pending ??= waiting.unsaved;
      sendNow(setState);
      if (!waiting.running) return Promise.resolve(!waiting.failed);
      return new Promise<boolean>((resolve) => waiting.idle.push(resolve));
    });
    return () => {
      unregister();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
      // Leaving the planner inside the app: send what's waiting too.
      if (!waiting.running) waiting.pending ??= waiting.unsaved;
      sendNow(() => {});
    };
  }, [bookId, save]);

  return (
    <div className="flex flex-col gap-3">
      {initialPlan.structure !== "junior_spine" ? (
        <ExplorerPlanner
          initialPlan={initialPlan}
          onPlanChange={onPlanChange}
          whenReady={makePagesFor}
          aiLabel={storylines?.label}
          storylines={storylines?.canAsk ? { view: storylines, ask: askStorylines, length: made === null ? { value: length, onChange: setLength } : null } : undefined}
        />
      ) : (
        <JuniorPlanner
          initialPlan={initialPlan}
          onPlanChange={onPlanChange}
          whenComplete={makePagesFor}
        />
      )}
      <SaveBar
        state={state}
        next={made === null ? undefined : { href: `/books/${encodeURIComponent(bookId)}/pages/1`, label: "Save and go to page 1" }}
        note={reviewing ? "Your draft isn’t in your book yet. Add it above, or choose not to use it." : undefined}
      />
    </div>
  );
}
