"use client";

import { useEffect, useRef } from "react";
import { lockPageWords, replacePageWords } from "@/lib/editor/pendingSaves";
import { onStoryDraft, takeDraftedWords } from "@/lib/storyDraft/run";

/**
 * Keeps an open page in step with a story draft writing its book (SS-247),
 * whichever screen started it. While the page is empty its words are locked
 * from before the draft starts until its words are in, so nothing typed
 * meanwhile is lost or saved over them. A page that has words is left alone.
 */
export function useDraftedWords({ bookId, pageId, empty, onWords }: { bookId: string; pageId: string; /** Whether the page has no words now. */ empty: boolean; onWords: (words: string) => void }): void {
  const latest = useRef({ empty, onWords });
  useEffect(() => {
    latest.current = { empty, onWords };
  }, [empty, onWords]);
  useEffect(() => {
    const show = (wasEmpty: boolean) => {
      const words = takeDraftedWords(pageId);
      if (words === undefined || !wasEmpty) return;
      replacePageWords(pageId, words);
      latest.current.onWords(words);
    };
    // A run may have ended between this page loading and opening.
    show(latest.current.empty);
    let open = true;
    const releases = new Set<() => void>();
    const stop = onStoryDraft(bookId, (run) => {
      const wasEmpty = latest.current.empty;
      const release = wasEmpty ? lockPageWords(pageId) : () => undefined;
      releases.add(release);
      void run.then(() => {
        if (open) show(wasEmpty);
        release();
        releases.delete(release);
      });
    });
    return () => {
      open = false;
      stop();
      for (const release of releases) release();
    };
  }, [bookId, pageId]);
}
