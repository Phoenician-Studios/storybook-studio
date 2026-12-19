// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Voice typing panel (SS-72). The mic is a fake: no audio is recorded, and
// the "clip" is synthetic bytes. The transcripts are made-up sentences.

let recorderState: "idle" | "starting" | "listening" | "denied" | "no_mic" = "idle";
let deliver: ((wav: Uint8Array<ArrayBuffer>) => void) | null = null;
const start = vi.fn();
const stop = vi.fn();
vi.mock("./useVoiceRecorder", () => ({
  useVoiceRecorder: (onClip: (wav: Uint8Array<ArrayBuffer>) => void) => {
    deliver = onClip;
    return { state: recorderState, seconds: 3, start, stop, cancel: vi.fn() };
  },
}));

const { VoiceTypingPanel } = await import("./VoiceTypingPanel");

const clip = new Uint8Array([1, 2, 3]);

beforeEach(() => {
  recorderState = "idle";
  deliver = null;
  start.mockReset();
  stop.mockReset();
});
afterEach(() => cleanup());

describe("VoiceTypingPanel (SS-72)", () => {
  it("opens with a large 'Say my words' button, says nothing is kept, and sends nothing until tapped", () => {
    const transcribe = vi.fn();
    render(<VoiceTypingPanel pageId="page-1" transcribe={transcribe} onAdd={vi.fn()} />);
    const button = screen.getByRole("button", { name: "Say my words" });
    expect(button.className).toContain("min-h-14");
    expect(button.className).toContain("min-w-14");
    expect(screen.getByText(/Nothing you say is recorded or kept/)).toBeTruthy();
    expect(transcribe).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("shows a clear listening state with a Stop button", () => {
    recorderState = "listening";
    render(<VoiceTypingPanel pageId="page-1" transcribe={vi.fn()} onAdd={vi.fn()} />);
    expect(screen.getByTestId("voice-listening").textContent).toContain("Listening");
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("shows the words to check first; nothing goes on the page until 'Add my words'", async () => {
    const transcribe = vi.fn().mockResolvedValue({ ok: true, text: "The synthetic dragon flew home." });
    const onAdd = vi.fn().mockReturnValue(true);
    render(<VoiceTypingPanel pageId="page-1" transcribe={transcribe} onAdd={onAdd} />);
    act(() => deliver?.(clip));
    await waitFor(() => expect(screen.getByTestId("voice-heard").textContent).toBe("The synthetic dragon flew home."));
    expect(transcribe).toHaveBeenCalledWith("page-1", clip);
    expect(onAdd).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Add my words" }));
    expect(onAdd).toHaveBeenCalledWith("The synthetic dragon flew home.");
    expect(screen.queryByTestId("voice-heard")).toBeNull();
  });

  it("keeps words the page can't take on screen, with a notice, instead of losing them (Codex, PR #92)", async () => {
    const onAdd = vi.fn().mockReturnValue(false);
    render(<VoiceTypingPanel pageId="page-1" transcribe={vi.fn().mockResolvedValue({ ok: true, text: "Synthetic words" })} onAdd={onAdd} />);
    act(() => deliver?.(clip));
    await waitFor(() => screen.getByRole("button", { name: "Add my words" }));
    fireEvent.click(screen.getByRole("button", { name: "Add my words" }));
    expect(screen.getByTestId("voice-heard").textContent).toBe("Synthetic words");
    expect(screen.getByText(/don’t fit on this page/)).toBeTruthy();
  });

  it("'Try again' drops the words without adding them", async () => {
    const onAdd = vi.fn();
    render(<VoiceTypingPanel pageId="page-1" transcribe={vi.fn().mockResolvedValue({ ok: true, text: "Synthetic words" })} onAdd={onAdd} />);
    act(() => deliver?.(clip));
    await waitFor(() => screen.getByRole("button", { name: "Try again" }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Say my words" })).toBeTruthy();
  });

  it("offers typing whenever voice typing can't help", async () => {
    const transcribe = vi.fn().mockResolvedValueOnce({ ok: false, reason: "no_speech" }).mockResolvedValueOnce({ ok: false, reason: "unavailable" }).mockRejectedValueOnce(new Error("offline"));
    render(<VoiceTypingPanel pageId="page-1" transcribe={transcribe} onAdd={vi.fn()} />);
    act(() => deliver?.(clip));
    await waitFor(() => expect(screen.getByText(/didn’t catch any words/)).toBeTruthy());
    act(() => deliver?.(clip));
    await waitFor(() => expect(screen.getByText(/isn’t available right now\. You can type/)).toBeTruthy());
    act(() => deliver?.(clip));
    await waitFor(() => expect(screen.getByText(/That didn’t work\. Try again, or type/)).toBeTruthy());
  });

  it("says when the microphone is off, and points to typing", () => {
    recorderState = "denied";
    render(<VoiceTypingPanel pageId="page-1" transcribe={vi.fn()} onAdd={vi.fn()} />);
    expect(screen.getByText(/microphone is turned off.*type your words/)).toBeTruthy();
  });

  it("tells a scribing grown-up whose words these are", () => {
    render(<VoiceTypingPanel pageId="page-1" transcribe={vi.fn()} onAdd={vi.fn()} scribingFor="Kid A" />);
    expect(screen.getByText("Writing for Kid A. These words are Kid A’s.")).toBeTruthy();
  });
});
