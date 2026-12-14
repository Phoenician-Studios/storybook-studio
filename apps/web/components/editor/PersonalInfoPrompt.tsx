"use client";

import { useEffect, useRef, useState } from "react";
import { localVoice, speakLocally } from "@/lib/editor/readAloud";

/** The prompt's words, short and plain so they read well aloud (ages 5–12). */
export const personalInfoPromptTitle = "Keep it private";
export const personalInfoPromptText =
  "This looks like real private information, like a phone number, an address, a school or someone’s full name. " +
  "In stories, made-up ones are safer. You can keep writing! A grown-up will check this page before the book is printed.";

/**
 * The gentle prompt the story-text filter (SS-106) shows when saved text
 * holds personal information. It never changes or hides the child's words
 * and doesn't stop them writing: it explains and goes away. Not an AI
 * feature, so no violet AI styling. Icon plus text, read-aloud with an
 * on-device voice, 52 px targets.
 */
export function PersonalInfoPrompt({ onDismiss }: { onDismiss: () => void }) {
  const okButton = useRef<HTMLButtonElement>(null);
  const [canHear, setCanHear] = useState(false);

  useEffect(() => {
    okButton.current?.focus();
    // Voices load asynchronously in some browsers.
    const update = () => setCanHear(localVoice() !== null);
    update();
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.addEventListener("voiceschanged", update);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", update);
  }, []);

  return (
    <section
      role="status"
      aria-labelledby="personal-info-title"
      onKeyDown={(e) => {
        if (e.key === "Escape") onDismiss();
      }}
      className="flex w-[320px] flex-col gap-3 rounded-[20px] border-2 border-marigold bg-white p-4 shadow-[0_10px_28px_rgba(30,39,64,.18)]"
    >
      <div className="flex items-center gap-3">
        <span className="grid h-12 w-12 flex-none place-items-center rounded-2xl bg-teal-soft" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#0B6E6A" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="5" y="11" width="14" height="10" rx="2" />
            <path d="M8 11V8a4 4 0 0 1 8 0v3" />
          </svg>
        </span>
        <h2 id="personal-info-title" className="font-story text-[22px] font-semibold text-ink">
          {personalInfoPromptTitle}
        </h2>
      </div>
      <p className="text-[18px] leading-snug text-ink">{personalInfoPromptText}</p>
      <div className="flex gap-2">
        {canHear ? (
          <button
            type="button"
            onClick={() => speakLocally(`${personalInfoPromptTitle}. ${personalInfoPromptText}`)}
            className="inline-flex min-h-[52px] flex-1 items-center justify-center gap-2 rounded-[14px] bg-teal-soft px-3 text-[17px] font-bold text-teal-dark focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 9v6h4l5 4V5L8 9z" />
              <path d="M16 9a4 4 0 0 1 0 6" />
            </svg>
            Hear it
          </button>
        ) : null}
        <button
          ref={okButton}
          type="button"
          onClick={onDismiss}
          className="min-h-[52px] flex-1 rounded-[14px] bg-teal px-3 text-[17px] font-bold text-white focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink"
        >
          OK
        </button>
      </div>
    </section>
  );
}
