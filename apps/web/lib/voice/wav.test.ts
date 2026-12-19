import { checkDictationAudio } from "@storybook-studio/ai";
import { describe, expect, it } from "vitest";
import { appendWords, encodeWav, joinChunks, resample } from "./wav";

// The browser-side clip encoder (SS-72). Synthetic tones only, never a voice.

const tone = (seconds: number, rate: number) => Float32Array.from({ length: Math.floor(seconds * rate) }, (_, i) => Math.sin(i / 10) * 0.5);

describe("the voice typing clip", () => {
  it("encodes a 48 kHz mic recording as the WAV the server accepts", () => {
    const wav = encodeWav(resample(tone(2, 48_000), 48_000));
    expect(checkDictationAudio(wav)).toEqual({ ok: true });
    expect(wav.byteLength).toBe(44 + 2 * 16_000 * 2);
  });

  it("clamps samples outside -1..1 and joins chunks in order", () => {
    const wav = encodeWav(Float32Array.from([2, -2, 0]));
    const view = new DataView(wav.buffer);
    expect(view.getInt16(44, true)).toBe(0x7fff);
    expect(view.getInt16(46, true)).toBe(-0x8000);
    expect([...joinChunks([Float32Array.from([1]), Float32Array.from([2, 3])])]).toEqual([1, 2, 3]);
    expect(resample(new Float32Array(0), 48_000).length).toBe(0);
  });

  it("puts dictated words after the page's words, never replacing them", () => {
    expect(appendWords("", "  The dragon flew. ")).toBe("The dragon flew.");
    expect(appendWords("Once upon a time.", "The dragon flew.")).toBe("Once upon a time. The dragon flew.");
    expect(appendWords("Once upon a time.\n", "The dragon flew.")).toBe("Once upon a time.\nThe dragon flew.");
    expect(appendWords("Kept words", "   ")).toBe("Kept words");
  });
});
