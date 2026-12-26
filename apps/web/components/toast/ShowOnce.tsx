"use client";

import { useEffect, useRef } from "react";
import { clearToasts, showToast, type ToastTone } from "@/lib/toast";

/** The answers this tab has had: the router may show a kept page again. */
const seen = new Set<string>();

/** Counts what the person did that an answer may follow: a form sent, or `expectAnswer`. */
let asked = 0;

/** The topics of the answers on show. The next answer replaces them, wherever on the page it appears. */
const answers = new Set<string>();

/**
 * Say that the person did something whose answer comes back in the address
 * without a form being sent, for example a button that ends in
 * `router.replace("…?suggestion=used")`. Without it, a second answer on the
 * same page looks like the page refreshing itself, and shows nothing. The
 * last answer's toast goes: a failure mustn't stay beside a retry that worked.
 */
export function expectAnswer(): void {
  asked += 1;
  for (const topic of answers) clearToasts(topic);
  answers.clear();
}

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
 * (or `expectAnswer` is called) and answered. A page that only refreshes itself (new picture addresses)
 * has a new `answer` too, but nobody did anything, so it says nothing.
 *
 * The outcome stays in the address. Taking it off with `history.replaceState`
 * makes the router reuse the old page when the next answer has the same
 * address, so a switch just turned off would still look on.
 */
export function ShowOnce({ answer, topic, message, tone }: { answer: string; topic: string; message: string; tone: ToastTone }) {
  // What had been asked when this last had an answer: null until the first.
  const answered = useRef<number | null>(null);
  useEffect(() => {
    document.addEventListener("submit", expectAnswer, true);
    return () => document.removeEventListener("submit", expectAnswer, true);
  }, []);
  useEffect(() => {
    if (seen.has(answer)) return;
    const show = answered.current !== asked && !reopened();
    seen.add(answer);
    answered.current = asked;
    if (!show) return;
    answers.add(topic);
    showToast({ message, tone, topic });
  }, [answer, topic, message, tone]);
  return null;
}
