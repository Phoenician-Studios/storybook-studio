"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import type { AiLabelView } from "@/components/ai/types";
import { flushPendingSaves, lockPageWords, replacePageWords } from "@/lib/editor/pendingSaves";
import { noteActionError } from "@/lib/outdatedPage";
import { toastsForThisPage } from "@/lib/toast";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";

/**
 * Above a page whose first words AI drafted (SS-247): says so, with the AI
 * helper label, and lets the author take them off again in one tap (SS-248,
 * owner decision 2026-12-26). The page goes back to having no words; what it
 * had, with any changes the author made, stays in its earlier versions.
 */
export function DraftedWords({
  pageId,
  label,
  canUndo,
  undo,
  onUndone,
}: {
  pageId: string;
  label: AiLabelView;
  /** Display only: the server action checks again. */
  canUndo: boolean;
  undo: (input: { pageId: string }) => Promise<{ readonly ok: boolean }>;
  onUndone: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const takeOff = async () => {
    const toasts = toastsForThisPage();
    setBusy(true);
    // Nothing typed meanwhile may be saved over the undo, and the latest changes are kept in the history.
    const release = lockPageWords(pageId);
    let done = false;
    try {
      done = (await flushPendingSaves()) && (await undo({ pageId })).ok;
    } catch (error) {
      noteActionError(error);
    }
    if (done) {
      replacePageWords(pageId, "");
      onUndone();
      toasts.show({ topic: "drafted-words", message: "The AI words are off this page. You can still find them in its earlier versions." });
      // The earlier versions, if open, and the offer to write empty pages come from the server.
      router.refresh();
    } else {
      toasts.show({ topic: "drafted-words", tone: "error", message: "That didn’t work, so your page is the same. Please try again." });
    }
    release();
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[16px]" data-testid="drafted-words">
      <AiHelperLabel label={label} />
      <p>First words on this page were drafted by AI. Change anything you like{canUndo ? ", or undo them" : ""}.</p>
      {canUndo ? (
        <button type="button" disabled={busy} onClick={() => void takeOff()} className={`min-h-12 rounded-[14px] border-2 border-ai bg-white px-5 text-[17px] font-bold text-ink disabled:opacity-60 ${focus}`}>
          <span aria-hidden="true">↩ </span>
          {busy ? "Undoing…" : "Undo the AI words"}
        </button>
      ) : null}
    </div>
  );
}
