"use client";

import { useEffect, useSyncExternalStore } from "react";
import { isPageOutdated, noteActionError, onPageOutdated } from "@/lib/outdatedPage";

const never = () => false;

/**
 * Says when this page is older than the server (SS-227), so nothing on it can
 * save until it's loaded again. It never reloads by itself: words that
 * haven't saved are only on this page, so the person copies them first. It
 * sits above the page, not over it, to leave those words in reach.
 */
export function OutdatedPageNotice({ reload = () => window.location.reload() }: { reload?: () => void }) {
  const outdated = useSyncExternalStore(onPageOutdated, isPageOutdated, never);
  // Actions nobody catches, such as a tap handler's.
  useEffect(() => {
    const onRejection = (event: PromiseRejectionEvent) => noteActionError(event.reason);
    window.addEventListener("unhandledrejection", onRejection);
    return () => window.removeEventListener("unhandledrejection", onRejection);
  }, []);

  if (!outdated) return null;
  return (
    <div role="alert" className="sticky top-0 z-50 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-b-2 border-line bg-white p-4 text-[18px] text-ink">
      <p>
        <strong>There’s a new version of this page.</strong> This one can’t save any more. Copy any new words you want to keep, then reload.
      </p>
      <button
        type="button"
        onClick={reload}
        className="min-h-12 rounded-[14px] bg-teal px-5 font-bold text-white focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal"
      >
        Reload the page
      </button>
    </div>
  );
}
