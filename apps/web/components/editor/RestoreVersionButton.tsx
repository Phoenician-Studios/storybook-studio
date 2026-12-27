"use client";

import { useState } from "react";
import { flushPendingSaves, holdDrawingSaves, lockPageWords } from "@/lib/editor/pendingSaves";
import { noteActionError } from "@/lib/outdatedPage";
import { restorePageVersionAction, type RestoreVersionResult } from "@/lib/editor/versionActions";

const focus = "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink";

/**
 * "Go back to this one" (SS-76). The page's words are locked and new drawing
 * saves held back first, then the editor's unsaved words and drawing are sent
 * and awaited (flushPendingSaves), so nothing lands after the restore and
 * overwrites it, and the page saved before the restore is the latest. Then it
 * restores and reloads the page, so the editor opens on the restored words,
 * layout and drawing; the holds last until the page goes. If the restore
 * fails, the holds are released and the button says so, ready to try again.
 * If a change (words, drawing or layout) didn't save, it stops before
 * restoring, so that change isn't lost. The page as it was is saved first on
 * the server, so a restore can be undone from the same list.
 */
export function RestoreVersionButton({ bookId, number, pageId, versionId }: { bookId: string; number: number; pageId: string; versionId: string }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const restore = async () => {
    setBusy(true);
    setProblem(null);
    const releaseWords = lockPageWords(pageId);
    const releaseDrawing = holdDrawingSaves();
    let result: RestoreVersionResult | "unsaved";
    try {
      // A change that didn't save is only on screen: going back now would lose it.
      result = (await flushPendingSaves()) ? await restorePageVersionAction({ pageId, versionId }) : "unsaved";
    } catch (error) {
      noteActionError(error);
      result = { ok: false, reason: "failed" };
    }
    if (result === "unsaved" || (!result.ok && result.reason !== "changed")) {
      releaseWords();
      releaseDrawing();
      setBusy(false);
      setProblem(
        result === "unsaved"
          ? "Your latest change isn’t saved yet, so we didn’t go back. Please try again in a moment."
          : result.reason === "signed_out"
            ? "You’re signed out. Ask a grown-up to sign in again."
            : "That didn’t work. Please try again.",
      );
      return;
    }
    const outcome = result.ok ? (result.personalInfo ? "check" : "ok") : "changed";
    // A full load on purpose: the editor's client state (words, drawing layers, undo) must start again from the page as saved.
    // `at` makes each address new: going back twice would otherwise only jump to #history, with no load, and leave the page locked (SS-248).
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(`/books/${encodeURIComponent(bookId)}/pages/${number}?history=1&restored=${outcome}&at=${Date.now()}#history`);
  };
  return (
    <span className="flex flex-col gap-1">
      <button
        type="button"
        disabled={busy}
        onClick={() => void restore()}
        className={`min-h-14 rounded-[16px] bg-teal px-5 text-[18px] font-bold text-white disabled:opacity-60 ${focus}`}
      >
        <span aria-hidden="true">↩ </span>
        {busy ? "Going back…" : "Go back to this one"}
      </button>
      {problem ? (
        <span role="alert" className="text-[16px] font-bold text-ink">
          {problem}
        </span>
      ) : null}
    </span>
  );
}
