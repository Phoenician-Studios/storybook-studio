"use client";

import { useEffect, useRef } from "react";
import { showToast, type ToastTone } from "@/lib/toast";

/** The answers this tab has had: the router may show a kept page again. */
const seen = new Set<string>();

/** Whether this page came from a reload or the back button, with an old outcome still in its address. */
function reopened(): boolean {
  if (seen.size > 0) return false;
  const [entry] = performance.getEntriesByType?.("navigation") ?? [];
  if (!entry || !["reload", "back_forward"].includes((entry as PerformanceNavigationTiming).type)) return false;
  const withoutHash = (url: string) => url.split("#")[0];
  return withoutHash(entry.name) === withoutHash(window.location.href);
}

/**
 * Shows the toast when the page arrives, and again when a form on it is sent
 * and answered. A page that only refreshes itself (new picture addresses)
 * has a new `answer` too, but nobody did anything, so it says nothing.
 *
 * The outcome stays in the address. Taking it off with `history.replaceState`
 * makes the router reuse the old page when the next answer has the same
 * address, so a switch just turned off would still look on.
 */
export function ShowOnce({ answer, topic, message, tone }: { answer: string; topic: string; message: string; tone: ToastTone }) {
  const due = useRef(true);
  useEffect(() => {
    const onSubmit = () => {
      due.current = true;
    };
    document.addEventListener("submit", onSubmit, true);
    return () => document.removeEventListener("submit", onSubmit, true);
  }, []);
  useEffect(() => {
    if (seen.has(answer)) return;
    const show = due.current && !reopened();
    seen.add(answer);
    due.current = false;
    if (show) showToast({ message, tone, topic });
  }, [answer, topic, message, tone]);
  return null;
}
