"use client";

import { useEffect, useState } from "react";
import { localVoice, speakLocally } from "@/lib/editor/readAloud";

/**
 * "Hear it" for a short piece of text on a kid screen (SS-90: a grown-up's
 * suggestion), so it doesn't rely on reading alone. On-device voices only
 * (lib/editor/readAloud.ts); hidden when the device has none.
 */
export function HearItButton({ text, label = "Hear it" }: { text: string; label?: string }) {
  const [canHear, setCanHear] = useState(false);
  useEffect(() => {
    // Voices load asynchronously in some browsers.
    const update = () => setCanHear(localVoice() !== null);
    update();
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.addEventListener("voiceschanged", update);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", update);
  }, []);
  if (!canHear) return null;
  return (
    <button
      type="button"
      onClick={() => speakLocally(text)}
      className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-[14px] bg-teal-soft px-4 text-[17px] font-bold text-teal-dark focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ink"
    >
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 9v6h4l5 4V5L8 9z" />
        <path d="M16 9a4 4 0 0 1 0 6" />
      </svg>
      {label}
    </button>
  );
}
