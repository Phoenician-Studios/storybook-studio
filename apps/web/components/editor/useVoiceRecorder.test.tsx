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
  const contexts: unknown[] = [];
  vi.stubGlobal(
    "AudioContext",
    class {
      constructor() {
        contexts.push(this);
      }
    },
  );
  const stream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
  return { getUserMedia, stopTrack, contexts, grant: () => grant(stream) };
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
    expect(mic.contexts).toHaveLength(0);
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
    expect(mic.contexts).toHaveLength(0);
    expect(result.current.state).toBe("idle");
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
