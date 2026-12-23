"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, type MouseEvent } from "react";
import { flushPendingSaves } from "@/lib/editor/pendingSaves";

/** The longest a tap waits for the last save before going home anyway. */
export const MAX_SAVE_WAIT_MS = 2000;

// The child's way home from a book (SS-217): a slim bar above the planner,
// editor, cover, flipbook and reader. It leads to the kid home only, never to
// the parent area. A tap first lets
// the last save land, so the home shows the newest hero or title (SS-218); a
// slow or failed save never holds the child here, and the screen sends its
// unsaved work again as it closes.
export function KidBackBar() {
  const router = useRouter();
  const leaving = useRef(false);

  async function goHome(event: MouseEvent<HTMLAnchorElement>) {
    // Opening it in a new tab leaves this page, and its autosave, as they are.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (leaving.current) return;
    leaving.current = true;
    const tooLong = new Promise<void>((resolve) => setTimeout(resolve, MAX_SAVE_WAIT_MS));
    await Promise.race([flushPendingSaves().catch(() => false), tooLong]);
    leaving.current = false;
    router.push("/kids/home");
  }

  return (
    <nav aria-label="My books" className="bg-paper-kid px-3 pt-3 font-body text-ink sm:px-6">
      <Link
        href="/kids/home"
        onClick={(event) => void goHome(event)}
        className="inline-flex min-h-14 items-center gap-2.5 rounded-2xl border-2 border-sand bg-white px-5 text-lg font-bold transition-colors duration-150 hover:bg-teal-soft active:bg-teal-soft focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold motion-reduce:transition-none"
      >
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 11l8-7 8 7M6 9.5V20h12V9.5M10 20v-6h4v6" />
        </svg>
        My books
      </Link>
    </nav>
  );
}
