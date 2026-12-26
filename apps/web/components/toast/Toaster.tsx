"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { HearItButton } from "@/components/editor/HearItButton";
import { currentToasts, dismissToast, keepToastsOf, noToasts, onToasts, toastDurationMs, type Toast } from "@/lib/toast";

/**
 * Where toasts show (SS-241, docs/skins.md): once in each layout that has
 * them, inside its route group, so they wear its skin. The two live regions
 * are always on the page, so screen readers announce what arrives in them.
 * A toast never takes focus.
 */
export function Toaster({ hearIt = false }: { /** Kid and editor screens: offer to read each toast out loud. */ hearIt?: boolean }) {
  const pathname = usePathname();
  const toasts = useSyncExternalStore(onToasts, currentToasts, noToasts);
  useEffect(() => {
    if (pathname !== null) keepToastsOf(window.location.pathname);
  }, [pathname]);

  const list = (tone: Toast["tone"]) => toasts.filter((t) => t.tone === tone).map((t) => <ToastCard key={t.id} toast={t} hearIt={hearIt} />);
  return (
    <section
      aria-label="Notifications"
      className={`pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col items-center gap-2 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] print:hidden ${hearIt ? "font-body" : ""}`}
    >
      <div role="alert" aria-atomic="false" className="flex w-full flex-col items-center gap-2">
        {list("error")}
      </div>
      <div role="status" aria-atomic="false" className="flex w-full flex-col items-center gap-2">
        {list("success")}
      </div>
    </section>
  );
}

function ToastCard({ toast, hearIt }: { toast: Toast; hearIt: boolean }) {
  // Someone reading it or on its buttons isn't rushed: the time starts again when they leave.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const { id, message, tone } = toast;
  const waiting = hovered || focused || tone === "error";
  useEffect(() => {
    if (waiting) return;
    const timer = setTimeout(() => dismissToast(id), toastDurationMs(message));
    return () => clearTimeout(timer);
  }, [id, message, waiting]);

  return (
    <div
      data-toast={tone}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      className={`toast-in pointer-events-auto flex w-full max-w-md flex-col items-start gap-1 rounded-card border-card bg-white p-2 pl-4 text-ink shadow-lg ${tone === "error" ? "border-danger" : "border-line"}`}
    >
      <div className="flex w-full items-center gap-3">
        <ToneIcon tone={tone} />
        <p className={`min-w-0 flex-1 font-strong leading-snug ${hearIt ? "text-[18px]" : ""}`}>{message}</p>
        <button
          type="button"
          aria-label="Close this message"
          onClick={() => dismissToast(id)}
          className="inline-flex size-12 flex-none items-center justify-center rounded-control text-ink-muted hover:bg-paper focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
      {hearIt ? <HearItButton text={message} /> : null}
    </div>
  );
}

function ToneIcon({ tone }: { tone: Toast["tone"] }) {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`flex-none ${tone === "error" ? "text-danger" : "text-success"}`}
    >
      <circle cx="12" cy="12" r="9.5" />
      <path d={tone === "error" ? "M12 7v6M12 16.8v.2" : "M8 12.5l2.8 2.8L16.2 9.5"} />
    </svg>
  );
}
