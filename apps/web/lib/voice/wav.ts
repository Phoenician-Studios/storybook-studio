// Voice typing's clip (SS-72), made in the browser with no SDK: the mic's
// samples, mixed to mono, resampled to 16 kHz and written as 16-bit PCM WAV
// (what packages/ai `checkDictationAudio` accepts). The clip only ever lives
// in this tab's memory until it is posted to our own server; it is never
// stored in the browser.
//
// The browser's own speech recognition (`SpeechRecognition`) is never used:
// in most browsers it sends the audio to the browser vendor's cloud.

export const clipSampleRate = 16_000;
/** Recording stops by itself before the vendor's 60-second limit. */
export const maxClipSeconds = 55;

/** Average `input` (at `fromRate`) down or up to `toRate` by linear interpolation. Pure. */
export function resample(input: Float32Array, fromRate: number, toRate: number = clipSampleRate): Float32Array {
  if (input.length === 0 || fromRate <= 0) return new Float32Array(0);
  if (fromRate === toRate) return input.slice();
  const length = Math.max(1, Math.floor((input.length * toRate) / fromRate));
  const out = new Float32Array(length);
  const step = fromRate / toRate;
  for (let i = 0; i < length; i++) {
    const at = i * step;
    const left = Math.floor(at);
    const right = Math.min(left + 1, input.length - 1);
    const frac = at - left;
    out[i] = (input[left] ?? 0) * (1 - frac) + (input[right] ?? 0) * frac;
  }
  return out;
}

/** Join recorded chunks into one buffer. */
export function joinChunks(chunks: readonly Float32Array[]): Float32Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Float32Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** 16 kHz mono samples (-1..1) as a 16-bit PCM WAV file. Pure. */
export function encodeWav(samples: Float32Array, rate: number = clipSampleRate): Uint8Array<ArrayBuffer> {
  const dataBytes = samples.length * 2;
  const bytes = new Uint8Array(44 + dataBytes);
  const view = new DataView(bytes.buffer);
  const put = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i));
  };
  put(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  put(8, "WAVE");
  put(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  put(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(44 + i * 2, Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), true);
  }
  return bytes;
}

/** The longest page text the server saves (`savePageTextAction`, packages/db `updatePageText`). */
export const maxPageTextLength = 2000;

/** Put dictated words after the page's words: a space between them, or a new line after a finished line. */
export function appendWords(existing: string, words: string): string {
  const add = words.trim();
  if (add === "") return existing;
  if (existing.trim() === "") return add;
  return /\s$/.test(existing) ? `${existing}${add}` : `${existing} ${add}`;
}
