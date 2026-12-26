"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import type { SaveState } from "@/lib/editor/saveState";
import { saveBeforeLeaving } from "@/lib/editor/saveBeforeLeaving";

const stateText: Readonly<Record<SaveState, string>> = {
  saved: "Saved",
  saving: "Saving…",
  failed: "Not saved yet. Your changes are still here, and your next change tries again.",
};

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";

/**
 * At the end of the planner and of each page (SS-244): whether the changes
 * are saved, and the next step. Saving is automatic; the button lets the last
 * save land first, then moves on. When that save fails it stays, and says so.
 */
export function SaveBar({
  state,
  next,
  note,
}: {
  state: SaveState;
  /** Where the button goes. Absent when there is no next step yet. */
  next?: { readonly href: string; readonly label: string };
  /** Shown in place of the button, when something needs an answer first. */
  note?: string;
}) {
  const router = useRouter();
  const leaving = useRef(false);
  const [stuck, setStuck] = useState(false);

  const go = async (href: string) => {
    if (leaving.current) return;
    leaving.current = true;
    setStuck(false);
    const saved = await saveBeforeLeaving();
    leaving.current = false;
    if (saved) router.push(href);
    else setStuck(true);
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[22px] border-2 border-sand bg-white p-4 text-ink">
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
        <p role="status" aria-live="polite" className="flex items-center gap-2 text-[18px] font-bold">
          {state === "saved" ? (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-teal">
              <path d="M5 12l5 5 9-10" />
            </svg>
          ) : null}
          {stateText[state]}
        </p>
        {state === "failed" ? null : <p className="text-[16px] text-ink-muted">Your changes save by themselves.</p>}
        {stuck ? (
          <p role="alert" className="text-[16px] font-bold text-error">
            That didn’t save, so we stayed here. Try again in a moment.
          </p>
        ) : null}
      </div>
      {note ? <p className="flex-1 basis-64 text-[17px]">{note}</p> : null}
      {next && !note ? (
        <button type="button" onClick={() => void go(next.href)} className={`min-h-[60px] rounded-[18px] bg-teal px-6 text-[18px] font-bold text-white ${focus}`}>
          {next.label}
        </button>
      ) : null}
    </div>
  );
}
