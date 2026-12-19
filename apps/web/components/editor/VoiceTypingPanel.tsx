"use client";

import { useState } from "react";
import type { VoiceTypingResult } from "@/lib/voice/types";
import { HearItButton } from "./HearItButton";
import { useVoiceRecorder } from "./useVoiceRecorder";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";
const target = `min-h-14 min-w-14 rounded-[14px] px-5 text-[18px] font-bold ${focus}`;

type Step =
  | { readonly kind: "ready" }
  | { readonly kind: "working" }
  | { readonly kind: "heard"; readonly text: string; readonly refused?: boolean }
  | { readonly kind: "message"; readonly text: string };

const messages = {
  no_speech: "I didn’t catch any words. Try again a bit closer, or type them.",
  try_again: "That didn’t work. Try again, or type your words.",
  unavailable: "Voice typing isn’t available right now. You can type your words.",
  signed_out: "Voice typing isn’t available right now. You can type your words.",
  denied: "The microphone is turned off for this page. A grown-up can turn it on, or you can type your words.",
  no_mic: "This device has no microphone we can use. You can type your words.",
  not_added: "Those words don’t fit on this page. Try saying less, or type them.",
} as const;

const intro = "Tap Say my words and talk. Tap Stop when you’re done. Then check the words and add them to your page.";

/**
 * Voice typing (SS-72; editor board, "Say my words"). The child taps the
 * mic, talks, taps Stop; our server turns the clip into words with the
 * speech vendor's real-time recognition (nothing is recorded or kept), and
 * the words come back here first. The child (or the grown-up scribing)
 * reads them and taps "Add my words" to put them after the page's words,
 * or "Try again". Nothing goes on the page on its own.
 *
 * Kid screens: every control is a 56 px button with an icon and a word,
 * reachable by keyboard; the mic state is shown in words, colour and an
 * icon, and announced; the instructions can be heard (on-device voice, our
 * own copy only, never the child's words). Typing always works: this is an
 * extra way in, never the only one.
 *
 * Not designed in the mockups beyond the "Say my words" button: the
 * listening and check states follow the Foundations board's components.
 */
export function VoiceTypingPanel({
  pageId,
  transcribe,
  onAdd,
  scribingFor,
}: {
  pageId: string;
  /** Posts the clip to the voice typing endpoint. */
  transcribe: (pageId: string, wav: Uint8Array<ArrayBuffer>) => Promise<VoiceTypingResult>;
  /** Puts the words after the page's words; false when the page can't take them. */
  onAdd: (words: string) => boolean;
  /** Scribe mode (SS-72): the child's nickname a grown-up is writing for. */
  scribingFor?: string;
}) {
  const [step, setStep] = useState<Step>({ kind: "ready" });
  const recorder = useVoiceRecorder((wav) => {
    setStep({ kind: "working" });
    transcribe(pageId, wav).then(
      (result) => setStep(result.ok ? { kind: "heard", text: result.text } : { kind: "message", text: messages[result.reason] }),
      () => setStep({ kind: "message", text: messages.try_again }),
    );
  });
  const listening = recorder.state === "listening";
  const starting = recorder.state === "starting";
  const working = step.kind === "working";
  const micProblem = recorder.state === "denied" || recorder.state === "no_mic" ? messages[recorder.state] : null;

  const add = () => {
    if (step.kind !== "heard") return;
    // Words the page can't take stay here, so nothing the child said is lost unsaved.
    setStep(onAdd(step.text) ? { kind: "ready" } : { kind: "heard", text: step.text, refused: true });
  };

  return (
    <section aria-labelledby="voice-typing-heading" className="flex max-w-md flex-col gap-3 rounded-3xl bg-white p-4 text-ink">
      <div className="flex items-center gap-2">
        <span className="grid h-10 w-10 place-items-center rounded-xl bg-paper-kid" aria-hidden="true">
          <MicIcon color="#B8432A" />
        </span>
        <h2 id="voice-typing-heading" className="flex-1 font-story text-[20px] font-semibold">
          Say my words
        </h2>
      </div>
      {scribingFor ? (
        <p className="rounded-2xl bg-teal-soft p-3 text-[16px] font-bold text-teal-dark">Writing for {scribingFor}. These words are {scribingFor}’s.</p>
      ) : null}
      <p className="text-[16px]">{intro}</p>
      <p className="text-[14px] text-ink-muted">A computer turns your voice into words. Nothing you say is recorded or kept.</p>

      <div aria-live="polite" className="flex flex-col gap-2">
        {listening ? (
          <p className="flex items-center gap-2 text-[18px] font-bold text-[#B8432A]" data-testid="voice-listening">
            <span className="h-4 w-4 animate-pulse rounded-full bg-[#B8432A] motion-reduce:animate-none" aria-hidden="true" />
            Listening… {recorder.seconds}s. Tap Stop when you’re done.
          </p>
        ) : null}
        {working ? <p className="text-[18px] font-bold text-teal">Turning your voice into words…</p> : null}
        {step.kind === "heard" ? (
          <div className="flex flex-col gap-1">
            <p className="text-[14px] font-bold text-ink-muted">I heard. Check the words before you add them:</p>
            <p className="rounded-2xl border-2 border-line bg-paper p-3 font-story text-[22px] leading-snug" data-testid="voice-heard">
              {step.text}
            </p>
            {step.refused ? <p className="text-[17px] font-bold text-[#B8432A]">{messages.not_added}</p> : null}
          </div>
        ) : null}
        {step.kind === "message" ? <p className="text-[17px]">{step.text}</p> : null}
        {micProblem ? <p className="text-[17px]">{micProblem}</p> : null}
      </div>

      <div className="flex flex-wrap gap-2">
        {listening ? (
          <button type="button" onClick={recorder.stop} className={`${target} flex flex-1 items-center justify-center gap-2 bg-ink text-white`}>
            <StopIcon />
            Stop
          </button>
        ) : step.kind === "heard" ? (
          <>
            <button type="button" onClick={add} className={`${target} flex flex-1 items-center justify-center gap-2 bg-teal text-white`}>
              <PlusIcon />
              Add my words
            </button>
            <button type="button" onClick={() => setStep({ kind: "ready" })} className={`${target} border-2 border-sand bg-white text-ink`}>
              Try again
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => {
              setStep({ kind: "ready" });
              void recorder.start();
            }}
            disabled={starting || working}
            aria-pressed={false}
            className={`${target} flex flex-1 items-center justify-center gap-[10px] bg-[#B8432A] text-white disabled:opacity-60`}
          >
            <MicIcon color="currentColor" />
            Say my words
          </button>
        )}
        <HearItButton text={intro} label="Hear how" />
      </div>
    </section>
  );
}

/** Post a clip to the voice typing endpoint (same origin only). */
export async function postVoiceClip(pageId: string, wav: Uint8Array<ArrayBuffer>): Promise<VoiceTypingResult> {
  const response = await fetch(`/api/pages/${encodeURIComponent(pageId)}/voice`, {
    method: "POST",
    headers: { "content-type": "audio/wav" },
    body: new Blob([wav], { type: "audio/wav" }),
    credentials: "same-origin",
    cache: "no-store",
  });
  const body: unknown = await response.json().catch(() => null);
  if (typeof body === "object" && body !== null && "ok" in body) {
    const b = body as { ok: unknown; text?: unknown; reason?: unknown };
    if (b.ok === true && typeof b.text === "string") return { ok: true, text: b.text };
    if (b.reason === "no_speech" || b.reason === "try_again" || b.reason === "signed_out") return { ok: false, reason: b.reason };
  }
  return { ok: false, reason: "unavailable" };
}

function MicIcon({ color }: { color: string }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <path d="M12 3a3 3 0 013 3v6a3 3 0 01-6 0V6a3 3 0 013-3zM5 11a7 7 0 0014 0M12 18v3" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
