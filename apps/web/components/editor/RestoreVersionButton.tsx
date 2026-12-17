"use client";

import { useState } from "react";
import { flushPendingSaves, lockPageWords } from "@/lib/editor/pendingSaves";
import { restorePageVersionAction } from "@/lib/editor/versionActions";

const focus = "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink";

/**
 * "Go back to this one" (SS-76). First waits for the editor's unsaved words
 * and drawing to land (flushPendingSaves), with the page's words locked, so
 * nothing arrives after the restore and overwrites it; then restores and
 * reloads the page, so the editor opens on the restored words, layout and
 * drawing. The page as it was is saved first on the server, so this can be
 * undone from the same list.
 */
export function RestoreVersionButton({ bookId, number, pageId, versionId }: { bookId: string; number: number; pageId: string; versionId: string }) {
  const [busy, setBusy] = useState(false);
  const restore = async () => {
    setBusy(true);
    const release = lockPageWords(pageId);
    let outcome = "failed";
    try {
      await flushPendingSaves();
      const result = await restorePageVersionAction({ pageId, versionId });
      outcome = result.ok ? (result.personalInfo ? "check" : "ok") : result.reason === "changed" ? "changed" : "failed";
    } finally {
      release();
    }
    // A full load on purpose: the editor's client state (words, drawing layers, undo) must start again from the restored page.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(`/books/${encodeURIComponent(bookId)}/pages/${number}?history=1&restored=${outcome}#history`);
  };
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void restore()}
      className={`min-h-14 rounded-[16px] bg-teal px-5 text-[18px] font-bold text-white disabled:opacity-60 ${focus}`}
    >
      <span aria-hidden="true">↩ </span>
      {busy ? "Going back…" : "Go back to this one"}
    </button>
  );
}
