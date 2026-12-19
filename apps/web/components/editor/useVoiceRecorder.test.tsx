// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useVoiceRecorder } from "./useVoiceRecorder";

// The voice typing mic (SS-72). A fake getUserMedia: no real mic or audio.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function fakeMic() {
  const stopTrack = vi.fn();
  let grant: (stream: MediaStream) => void = () => {};
  const getUserMedia = vi.fn(() => new Promise<MediaStream>((resolve) => (grant = resolve)));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const contexts: { closed: boolean }[] = [];
  let startState = "suspended";
  const resume = vi.fn();
  vi.stubGlobal(
    "AudioContext",
    class {
      closed = false;
      state = startState;
      sampleRate = 48_000;
      constructor() {
        contexts.push(this);
      }
      resume() {
        resume();
        this.state = "running";
        return Promise.resolve();
      }
      close() {
        this.closed = true;
        return Promise.resolve();
      }
      createMediaStreamSource() {
        return { connect: () => undefined };
      }
      createScriptProcessor() {
        return { connect: () => undefined, disconnect: () => undefined, onaudioprocess: null };
      }
      get destination() {
        return {};
      }
    },
  );
  const stream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
  return { getUserMedia, stopTrack, contexts, resume, grant: () => grant(stream), stayStuck: () => (startState = "stuck") };
}

describe("useVoiceRecorder", () => {
  it("frees the mic and records nothing when the panel goes away while the permission prompt is open (Codex, PR #92)", async () => {
    const mic = fakeMic();
    const onClip = vi.fn();
    const { result, unmount } = renderHook(() => useVoiceRecorder(onClip));
    let starting: Promise<void> = Promise.resolve();
    act(() => {
      starting = result.current.start();
    });
    expect(mic.getUserMedia).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => {
      mic.grant();
      await starting;
    });
    expect(mic.stopTrack).toHaveBeenCalledTimes(1);
    expect(mic.contexts.every((c) => c.closed)).toBe(true);
    expect(onClip).not.toHaveBeenCalled();
  });

  it("frees the mic when cancelled before permission is given", async () => {
    const mic = fakeMic();
    const { result } = renderHook(() => useVoiceRecorder(vi.fn()));
    let starting: Promise<void> = Promise.resolve();
    act(() => {
      starting = result.current.start();
    });
    act(() => result.current.cancel());
    await act(async () => {
      mic.grant();
      await starting;
    });
    expect(mic.stopTrack).toHaveBeenCalledTimes(1);
    expect(mic.contexts.every((c) => c.closed)).toBe(true);
    expect(result.current.state).toBe("idle");
  });

  it("makes and resumes the audio context in the tap, before waiting for the mic, so Safari records sound (code-review, PR #92)", async () => {
    const mic = fakeMic();
    const { result } = renderHook(() => useVoiceRecorder(vi.fn()));
    let starting: Promise<void> = Promise.resolve();
    act(() => {
      starting = result.current.start();
    });
    // Still waiting for the permission prompt, and the context already exists and was resumed.
    expect(mic.contexts).toHaveLength(1);
    expect(mic.resume).toHaveBeenCalledTimes(1);
    await act(async () => {
      mic.grant();
      await starting;
    });
    expect(result.current.state).toBe("listening");
    act(() => result.current.cancel());
  });

  it("says there's no mic when the browser won't let the audio run, and frees it", async () => {
    const mic = fakeMic();
    mic.stayStuck();
    const { result } = renderHook(() => useVoiceRecorder(vi.fn()));
    let starting: Promise<void> = Promise.resolve();
    act(() => {
      starting = result.current.start();
    });
    await act(async () => {
      mic.grant();
      await starting;
    });
    expect(result.current.state).toBe("no_mic");
    expect(mic.stopTrack).toHaveBeenCalledTimes(1);
    expect(mic.contexts[0]?.closed).toBe(true);
  });

  it("says there's no mic where the browser has none", async () => {
    vi.stubGlobal("navigator", {});
    const { result } = renderHook(() => useVoiceRecorder(vi.fn()));
    await act(async () => {
      await result.current.start();
    });
    expect(result.current.state).toBe("no_mic");
  });
});
