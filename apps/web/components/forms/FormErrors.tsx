"use client";

import { useEffect } from "react";
import { checkMatches, isFormField } from "./fieldProblem";
import { clearProblem, refreshProblem, showProblem } from "./fieldMessages";

// Our own form errors, on every form in the app (SS-224, docs/skins.md): one
// listener in the root layout in place of the browser's error bubbles. When a
// form can't be sent, each field that needs fixing gets a message beside it,
// and the page goes to the first one and puts the cursor there. When the
// server sends an error back (`role="alert"`), the page goes to that.
//
// Forms need nothing extra: the rules are the ones on their fields. Without
// JavaScript the browser's own messages still work. A form with `noValidate`
// (the waitlist's) keeps its own. Nothing here is stored or sent.

/** How long after a submit an error from the server still counts as its answer. */
const answerWindowMs = 30_000;

function bringIntoView(element: Element): void {
  const { top, bottom } = element.getBoundingClientRect();
  // Room for the header that stays at the top.
  if (top >= 80 && bottom <= window.innerHeight) return;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  element.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
}

/** The first error on show that isn't one of ours beside a field. */
function serverError(): Element | null {
  return [...document.querySelectorAll('main [role="alert"]')].find((alert) => alert.textContent?.trim()) ?? null;
}

export function FormErrors() {
  useEffect(() => {
    const stop = new AbortController();
    const listen = { capture: true, signal: stop.signal };
    let goingToFirst: ReturnType<typeof setTimeout> | undefined;

    // The browser reports every wrong field, in page order, before a submit is given up.
    document.addEventListener(
      "invalid",
      (event) => {
        const field = event.target;
        if (!isFormField(field)) return;
        const message = showProblem(field);
        if (!message) return;
        event.preventDefault();
        if (goingToFirst !== undefined) return;
        // Once every message is in place, so nothing moves after the scroll.
        goingToFirst = setTimeout(() => {
          goingToFirst = undefined;
          if (!field.isConnected) return;
          field.focus({ preventScroll: true });
          bringIntoView(message.isConnected ? message : field);
        });
      },
      listen,
    );

    const onEdit = (event: Event) => {
      const field = event.target;
      if (!isFormField(field)) return;
      if (field.form) {
        checkMatches(field.form);
        for (const other of field.form.elements) if (isFormField(other) && other.dataset.match) refreshProblem(other);
      }
      refreshProblem(field);
    };
    document.addEventListener("input", onEdit, listen);
    document.addEventListener("change", onEdit, listen);

    // An error from the server: on the page it sends the browser to, or put on this one after a submit.
    let submittedAt = 0;
    const answer = new MutationObserver((changes) => {
      if (Date.now() - submittedAt > answerWindowMs) return answer.disconnect();
      const alert = changes
        .map(({ target }) => (target instanceof Element ? target : target.parentElement))
        .flatMap((el) => [el?.closest('main [role="alert"]') ?? null, ...(el?.querySelectorAll('main [role="alert"]') ?? [])])
        .find((el) => el?.textContent?.trim());
      if (!alert) return;
      answer.disconnect();
      requestAnimationFrame(() => bringIntoView(alert));
    });
    document.addEventListener(
      "submit",
      () => {
        submittedAt = Date.now();
        answer.observe(document.body, { childList: true, characterData: true, subtree: true });
      },
      listen,
    );
    document.addEventListener(
      "reset",
      (event) => {
        if (!(event.target instanceof HTMLFormElement)) return;
        for (const field of event.target.elements) if (isFormField(field)) clearProblem(field);
      },
      listen,
    );
    const already = serverError();
    if (already) bringIntoView(already);

    return () => {
      stop.abort();
      clearTimeout(goingToFirst);
      answer.disconnect();
    };
  }, []);
  return null;
}
