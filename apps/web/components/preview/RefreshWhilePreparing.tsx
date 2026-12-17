"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** How often to look again while the PDF is being made. */
export const PDF_POLL_MS = 5_000;
/** Stop looking after this many tries (the server calls a PDF failed after 15 minutes anyway). */
export const PDF_POLL_LIMIT = 180;

/**
 * While the book's PDF is being made (SS-104), ask the server for the page
 * again every few seconds (`router.refresh()`, which keeps the open page), so
 * the download button appears once it's ready. Renders nothing.
 */
export function RefreshWhilePreparing() {
  const router = useRouter();
  useEffect(() => {
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      if (tries > PDF_POLL_LIMIT) clearInterval(timer);
      else router.refresh();
    }, PDF_POLL_MS);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}
