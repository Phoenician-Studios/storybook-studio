"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AiHelperLabel } from "@/components/ai/AiHelperLabel";
import type { AiLabelView } from "@/components/ai/types";
import { flushPendingSaves } from "@/lib/editor/pendingSaves";
import { readBackAudioType, type ReadBackResult } from "@/lib/readBack/types";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";

type State = "idle" | "loading" | "playing" | "needs_words" | "unavailable";

/** Something that plays one clip. The browser's `Audio` in the app; a fake in tests. */
export interface ClipPlayer {
  play(): Promise<void>;
  pause(): void;
  onended: (() => void) | null;
  onerror: (() => void) | null;
}

function browserPlayer(url: string): ClipPlayer {
  const audio = new Audio(url);
  const player: ClipPlayer = { play: () => audio.play(), pause: () => audio.pause(), onended: null, onerror: null };
  audio.addEventListener("ended", () => player.onended?.());
  audio.addEventListener("error", () => player.onerror?.());
  return player;
}

/** The button's words. The editor's are the default; the web flipbook viewer (SS-102) passes its own. */
export interface ReadBackWords {
  readonly hear: string;
  readonly reading: string;
  readonly needsWords: string;
  readonly unavailable: string;
}

const editorWords: ReadBackWords = {
  hear: "Hear my page",
  reading: "Reading your page…",
  needsWords: "Write a few words on your page first. Then you can hear them.",
  unavailable: "The voice isn’t available right now. You can read your page out loud!",
};

/**
 * "Hear my page" (SS-78; editor board, top bar): the page's own saved words
 * read aloud by a computer voice, so the child hears their story. One tap
 * plays it once; "Stop" stops it. The audio comes from our own server as a
 * `blob:` in this tab's memory and is thrown away when it ends: nothing is
 * stored, and the browser talks to no one but our own origin.
 *
 * It is labelled "Computer voice" (icon and words, never colour alone), and
 * the state is always in words too ("Getting the voice ready…", "Reading
 * your page…"), announced to screen readers.
 */
export function ReadBackButton({
  pageId,
  label,
  fetchAudio,
  createPlayer = browserPlayer,
  words = editorWords,
  flushFirst = true,
}: {
  pageId: string;
  /** The "Computer voice" label (packages/ai `aiOutputLabel("read_aloud")`), passed in by the server. */
  label: AiLabelView;
  fetchAudio: (pageId: string) => Promise<ReadBackResult>;
  /** Tests pass a fake player. */
  createPlayer?: (url: string) => ClipPlayer;
  words?: ReadBackWords;
  /** Send the editor's unsaved words first. False where nothing is edited (the flipbook viewer). */
  flushFirst?: boolean;
}) {
  const [state, setState] = useState<State>("idle");
  const playing = useRef<{ player: ClipPlayer; url: string } | null>(null);
  // A newer tap, a stop or leaving the page makes an older answer stale: it is dropped, never played.
  const turn = useRef(0);

  const stop = useCallback(() => {
    turn.current += 1;
    const current = playing.current;
    playing.current = null;
    if (current) {
      current.player.onended = null;
      current.player.onerror = null;
      current.player.pause();
      URL.revokeObjectURL(current.url);
    }
  }, []);

  // Leaving the page stops the voice and frees the audio.
  useEffect(() => stop, [stop]);

  const hear = async () => {
    stop();
    const mine = turn.current;
    setState("loading");
    try {
      // The voice reads the page's saved words: send any the editor hasn't yet.
      if (flushFirst && !(await flushPendingSaves())) {
        if (turn.current === mine) setState("unavailable");
        return;
      }
      const result = await fetchAudio(pageId);
      if (turn.current !== mine) return;
      if (!result.ok) {
        setState(result.reason === "needs_words" ? "needs_words" : "unavailable");
        return;
      }
      const url = URL.createObjectURL(result.audio);
      const player = createPlayer(url);
      playing.current = { player, url };
      const done = (next: State) => () => {
        if (playing.current?.player !== player) return;
        stop();
        setState(next);
      };
      player.onended = done("idle");
      player.onerror = done("unavailable");
      setState("playing");
      await player.play();
    } catch {
      if (turn.current !== mine) return;
      stop();
      setState("unavailable");
    }
  };

  const isPlaying = state === "playing";
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        type="button"
        onClick={() => {
          if (isPlaying) {
            stop();
            setState("idle");
          } else void hear();
        }}
        disabled={state === "loading"}
        aria-pressed={isPlaying}
        className={`inline-flex min-h-14 min-w-14 items-center justify-center gap-2 rounded-2xl bg-teal-soft px-5 text-[18px] font-bold text-teal-dark disabled:opacity-60 ${focus}`}
      >
        {isPlaying ? <StopIcon /> : <SpeakerIcon />}
        {isPlaying ? "Stop" : words.hear}
      </button>
      <AiHelperLabel label={label} kid={isPlaying} />
      <p aria-live="polite" className="text-[16px] font-bold text-ink">
        {state === "loading" ? "Getting the voice ready…" : null}
        {state === "playing" ? words.reading : null}
        {state === "needs_words" ? words.needsWords : null}
        {state === "unavailable" ? words.unavailable : null}
      </p>
    </div>
  );
}

/** Ask our own server to read `pageId` aloud. Same origin only; the request carries no text. */
export async function postReadBack(pageId: string): Promise<ReadBackResult> {
  const response = await fetch(`/api/pages/${encodeURIComponent(pageId)}/read-back`, { method: "POST", credentials: "same-origin", cache: "no-store" });
  const type = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (response.ok && type === readBackAudioType) return { ok: true, audio: await response.blob() };
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && "reason" in body) {
      const { reason } = body as { reason: unknown };
      if (reason === "needs_words" || reason === "signed_out") return { ok: false, reason };
    }
  } catch {
    // Not JSON: fall through to the one friendly answer.
  }
  return { ok: false, reason: "unavailable" };
}

function SpeakerIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 9v6h4l5 4V5L8 9z" />
      <path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}
