"use client";

import type { SuggestionKind } from "@storybook-studio/db/access";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { expectAnswer } from "@/components/toast/ShowOnce";
import { flushPendingSaves, lockPageWords, replacePageWords } from "@/lib/editor/pendingSaves";
import { decideSuggestionAction } from "@/lib/editor/suggestionActions";

const focus = "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink";

/**
 * Use or dismiss one suggestion (SS-90). Taking new words first waits for the
 * editor's own unsaved words to land (flushPendingSaves), so they can't
 * arrive after and overwrite the suggestion; then the editor shows the new
 * words in place (replacePageWords), with no reload, so a drawing it is
 * still saving is kept. The page's words are locked throughout, so nothing
 * typed meanwhile can be saved over them. The page then updates its list
 * and message in place.
 * "Use these words" shows only to someone who may change the words.
 */
export function SuggestionDecision({
  bookId,
  number,
  pageId,
  suggestionId,
  kind,
  canTakeWords,
}: {
  bookId: string;
  number: number;
  pageId: string;
  suggestionId: string;
  kind: SuggestionKind;
  canTakeWords: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  // Gone (the child moved to another page): a late answer changes nothing on screen.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const decide = async (decision: "take" | "dismiss") => {
    setBusy(true);
    // Taking words: nothing typed from now until the new words are in can be saved over them.
    const release = decision === "take" ? lockPageWords(pageId) : null;
    try {
      if (decision === "take") await flushPendingSaves();
      const result = await decideSuggestionAction({ suggestionId, decision });
      // Only this page's editor, if it's still open, gets the new words.
      if (result.ok && result.text !== null) replacePageWords(pageId, result.text);
      if (!mounted.current) return;
      const outcome = !result.ok ? "failed" : result.text !== null ? "used" : "dismissed";
      expectAnswer();
      router.replace(`/books/${encodeURIComponent(bookId)}/pages/${number}?suggestion=${outcome}`, { scroll: false });
    } finally {
      release?.();
      if (mounted.current) setBusy(false);
    }
  };
  const button = (decision: "take" | "dismiss", label: string, mark: string, primary: boolean) => (
    <button
      type="button"
      disabled={busy}
      onClick={() => void decide(decision)}
      className={`min-h-[52px] rounded-[14px] px-4 text-[17px] font-bold ${primary ? "bg-teal text-white" : "border-2 border-line bg-white"} ${focus}`}
    >
      <span aria-hidden="true">{mark} </span>
      {label}
    </button>
  );
  return (
    <div className="flex flex-wrap gap-2">
      {kind === "words" ? (
        <>
          {canTakeWords ? button("take", "Use these words", "✓", true) : null}
          {button("dismiss", "No thanks", "✕", false)}
        </>
      ) : (
        button("dismiss", "Got it", "✓", true)
      )}
    </div>
  );
}
