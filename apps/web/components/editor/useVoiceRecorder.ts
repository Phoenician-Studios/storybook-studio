"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { encodeWav, joinChunks, maxClipSeconds, resample } from "@/lib/voice/wav";

// The mic for voice typing (SS-72). Records one short clip into this tab's
// memory, with the browser's own Web Audio only (no SDK, nothing sent
// anywhere while recording), and hands it back as a 16 kHz WAV when the
// child taps Stop or after 55 seconds. The mic is released as soon as the
// clip ends; nothing is kept in the browser after it is sent.
//
// Never uses the browser's own speech recognition (`SpeechRecognition`):
// in most browsers it sends the audio to the browser vendor's cloud.

export type RecorderState = "idle" | "starting" | "listening" | "denied" | "no_mic";

interface Live {
  readonly stream: MediaStream;
  readonly context: AudioContext;
  readonly node: ScriptProcessorNode;
  readonly chunks: Float32Array[];
  readonly timer: ReturnType<typeof setTimeout>;
}

export function useVoiceRecorder(onClip: (wav: Uint8Array<ArrayBuffer>) => void) {
  const [state, setState] = useState<RecorderState>("idle");
  const [seconds, setSeconds] = useState(0);
  const live = useRef<Live | null>(null);
  // Bumped by every start and cancel: a start whose mic arrives after a
  // cancel (the child left while the permission prompt was open) drops it.
  const attempt = useRef(0);
  const ticker = useRef<ReturnType<typeof setInterval> | null>(null);
  const onClipRef = useRef(onClip);
  useEffect(() => {
    onClipRef.current = onClip;
  }, [onClip]);

  const release = useCallback(() => {
    const current = live.current;
    live.current = null;
    if (ticker.current !== null) clearInterval(ticker.current);
    ticker.current = null;
    if (current === null) return null;
    clearTimeout(current.timer);
    current.node.disconnect();
    current.node.onaudioprocess = null;
    for (const track of current.stream.getTracks()) track.stop();
    const rate = current.context.sampleRate;
    void current.context.close();
    return { chunks: current.chunks, rate };
  }, []);

  const stop = useCallback(() => {
    const done = release();
    setState("idle");
    setSeconds(0);
    if (done === null) return;
    const wav = encodeWav(resample(joinChunks(done.chunks), done.rate));
    done.chunks.length = 0;
    onClipRef.current(wav);
  }, [release]);

  const cancel = useCallback(() => {
    attempt.current += 1;
    const done = release();
    if (done !== null) done.chunks.length = 0;
    setState("idle");
    setSeconds(0);
  }, [release]);

  const start = useCallback(async () => {
    if (live.current !== null) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
      setState("no_mic");
      return;
    }
    const mine = ++attempt.current;
    setState("starting");
    // Made in the tap itself, before any await: Safari on iPad and iPhone
    // starts an AudioContext made later suspended, and records silence (code-review, PR #92).
    const context = new AudioContext();
    const resuming = context.state === "suspended" ? context.resume().catch(() => undefined) : Promise.resolve();
    const drop = (stream: MediaStream | null) => {
      for (const track of stream?.getTracks() ?? []) track.stop();
      void context.close().catch(() => undefined);
    };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    } catch (error) {
      drop(null);
      if (mine === attempt.current) setState(error instanceof DOMException && error.name === "NotAllowedError" ? "denied" : "no_mic");
      return;
    }
    await resuming;
    if (mine !== attempt.current || live.current !== null) {
      // Cancelled (or unmounted) while the permission prompt was open: free the mic, record nothing.
      drop(stream);
      return;
    }
    if (context.state !== "running") {
      // The browser won't let it run: no sound would be recorded.
      drop(stream);
      setState("no_mic");
      return;
    }
    const source = context.createMediaStreamSource(stream);
    const node = context.createScriptProcessor(4096, 1, 1);
    const chunks: Float32Array[] = [];
    node.onaudioprocess = (event) => {
      chunks.push(event.inputBuffer.getChannelData(0).slice());
    };
    source.connect(node);
    node.connect(context.destination);
    const timer = setTimeout(() => stop(), maxClipSeconds * 1000);
    live.current = { stream, context, node, chunks, timer };
    const began = Date.now();
    ticker.current = setInterval(() => setSeconds(Math.floor((Date.now() - began) / 1000)), 500);
    setState("listening");
  }, [stop]);

  // Leaving the page drops the clip and frees the mic.
  useEffect(() => cancel, [cancel]);

  return { state, seconds, start, stop, cancel };
}
