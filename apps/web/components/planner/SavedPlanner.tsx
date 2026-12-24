"use client";

import { useEffect, useRef, useState } from "react";
import type { StoryPageCount } from "@storybook-studio/book-layout";
import { registerPendingSave } from "@/lib/editor/pendingSaves";
import { noteActionError } from "@/lib/outdatedPage";
import { makeOutlinePagesAction, saveStoryPlanAction, type MakePagesResult, type SavePlanResult } from "@/lib/planner/actions";
import type { PlannerPlan } from "@/lib/planner/plans";
import { ExplorerPlanner } from "./ExplorerPlanner";
import { JuniorPlanner } from "./JuniorPlanner";
import { MakePages } from "./MakePages";

/** How long typing pauses before the plan is saved. Taps save at the same pace. */
export const SAVE_DELAY_MS = 700;

type SaveState = "saved" | "saving" | "failed";

interface SaveQueue {
  pending: PlannerPlan | null;
  running: boolean;
  /** Whether the last save failed. */
  failed: boolean;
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
}: {
  bookId: string;
  initialPlan: PlannerPlan;
  /** The outline's length once the book's pages are made (SS-70). */
  pageCount?: StoryPageCount | null;
  /** Tests pass fakes. */
  save?: (input: { bookId: string; plan: PlannerPlan }) => Promise<SavePlanResult>;
  makePages?: (input: { bookId: string; storyPages: StoryPageCount }) => Promise<MakePagesResult>;
}) {
  const [state, setState] = useState<SaveState>("saved");
  const [made, setMade] = useState<StoryPageCount | null>(pageCount);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const queue = useRef<SaveQueue>({ pending: null, running: false, failed: false, idle: [] });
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
      sendNow(() => {});
    };
  }, [bookId, save]);

  return (
    <div className="flex flex-col gap-3">
      {initialPlan.structure !== "junior_spine" ? (
        <ExplorerPlanner
          initialPlan={initialPlan}
          onPlanChange={onPlanChange}
          whenReady={(plan) => <MakePages bookId={bookId} plan={plan} made={made} onMade={setMade} makePages={makePages} />}
        />
      ) : (
        <JuniorPlanner
          initialPlan={initialPlan}
          onPlanChange={onPlanChange}
          whenComplete={(plan) => <MakePages bookId={bookId} plan={plan} made={made} onMade={setMade} makePages={makePages} />}
        />
      )}
      <p role="status" aria-live="polite" className="text-base text-ink-muted">
        {state === "saved" ? "Saved" : state === "saving" ? "Saving…" : "Not saved yet. Your answers are still here, and your next answer tries again."}
      </p>
    </div>
  );
}
