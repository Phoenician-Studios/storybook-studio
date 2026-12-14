"use client";

import { useState } from "react";
import { signInChildAction } from "@/lib/kids/actions";
import { passwordPictures } from "@/lib/kids/pictures";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";
const length = 4;

// The picture password pad (SS-64), from the Kid sign-in board. A child taps
// 4 pictures; each picture is one digit of their PIN, shown small on the
// button so an Explorer child can use the numbers instead. The tapped digits
// stay in this form until it is sent: nothing is stored on the device.
// Buttons are at least 96 px, and every picture has a name and an icon, so
// it doesn't rely on reading alone.
export function PicturePad({ childProfileId, explorer }: { readonly childProfileId: string; readonly explorer: boolean }) {
  const [picks, setPicks] = useState<string[]>([]);
  const done = picks.length === length;

  return (
    <form action={signInChildAction} className="flex flex-1 flex-col gap-5">
      <input type="hidden" name="childProfileId" value={childProfileId} />
      <input type="hidden" name="pin" value={picks.join("")} />

      <div className="flex justify-center gap-3.5" role="status" aria-live="polite" aria-label={`${picks.length} of ${length} pictures chosen`}>
        {Array.from({ length }, (_, i) => (
          <span
            key={i}
            aria-hidden="true"
            className={`h-7 w-7 rounded-full border-[3px] border-teal ${i < picks.length ? "bg-teal" : "bg-white"}`}
          />
        ))}
      </div>

      <div className="grid grid-cols-3 gap-3 sm:grid-cols-5">
        {passwordPictures.map((picture) => (
          <button
            key={picture.digit}
            type="button"
            disabled={done}
            aria-label={explorer ? `${picture.name}, ${picture.digit}` : picture.name}
            onClick={() => setPicks((p) => (p.length < length ? [...p, picture.digit] : p))}
            style={{ background: picture.bg }}
            className={`flex min-h-24 min-w-24 flex-col items-center justify-center gap-1 rounded-3xl border-[3px] border-transparent text-ink active:border-teal disabled:opacity-60 ${focus}`}
          >
            <svg width="52" height="52" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d={picture.d} fill={picture.fill} />
            </svg>
            <span className="text-base font-bold">{picture.name}</span>
            <span className={explorer ? "text-lg font-bold" : "text-xs text-ink-muted"}>{picture.digit}</span>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={() => setPicks([])}
          className={`inline-flex min-h-14 items-center gap-2 rounded-2xl border-2 border-sand bg-white px-5 text-lg font-bold text-ink ${focus}`}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
            <path d="M4 12a8 8 0 108-8H8M8 4l-3 3 3 3" />
          </svg>
          Start over
        </button>
        <span className="flex-1 text-[15px] text-ink-muted">Forgot? Ask a grown-up to help.</span>
        {done ? (
          <button
            type="submit"
            className={`inline-flex min-h-[60px] items-center gap-2.5 rounded-[18px] bg-teal px-6 text-xl font-bold text-white ${focus}`}
          >
            Open my books
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </button>
        ) : null}
      </div>
    </form>
  );
}
