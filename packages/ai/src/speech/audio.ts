// The audio voice typing accepts (SS-72): one short WAV clip, 16 kHz, mono,
// 16-bit PCM, at most 60 seconds (the limit of Azure AI Speech's real-time
// REST recognition for short audio). The browser records it and encodes it
// itself (no SDK), and sends it to our server only; nothing in the browser
// talks to the speech vendor.
//
// The clip lives in memory only, for one request: it is never written to R2,
// D1, a log or a cache. Validation reads the header and the sizes, never the
// samples.

export const dictationSampleRate = 16_000;
export const maxDictationSeconds = 60;
const bytesPerSecond = dictationSampleRate * 2;
/** The largest clip accepted: 60 seconds of samples plus a generous header. */
export const maxDictationBytes = maxDictationSeconds * bytesPerSecond + 1024;
/** Less than a quarter of a second of sound isn't worth sending. */
const minDataBytes = Math.floor(bytesPerSecond / 4);

export type DictationAudioProblem = "too_large" | "too_short" | "not_wav" | "wrong_format";

export type DictationAudioCheck = { readonly ok: true } | { readonly ok: false; readonly problem: DictationAudioProblem };

function ascii(bytes: Uint8Array, at: number, text: string): boolean {
  for (let i = 0; i < text.length; i++) if (bytes[at + i] !== text.charCodeAt(i)) return false;
  return true;
}

/** Check a clip is the one format we send: 16 kHz mono 16-bit PCM WAV, a quarter second to 60 seconds. */
export function checkDictationAudio(bytes: Uint8Array): DictationAudioCheck {
  if (bytes.byteLength > maxDictationBytes) return { ok: false, problem: "too_large" };
  if (bytes.byteLength < 12 || !ascii(bytes, 0, "RIFF") || !ascii(bytes, 8, "WAVE")) return { ok: false, problem: "not_wav" };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  let formatOk: boolean | null = null;
  // Walk the chunks: "fmt " must come before "data". A bounded loop over a bounded buffer.
  while (offset + 8 <= bytes.byteLength) {
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (ascii(bytes, offset, "fmt ")) {
      if (size < 16 || body + 16 > bytes.byteLength) return { ok: false, problem: "not_wav" };
      const format = view.getUint16(body, true);
      const channels = view.getUint16(body + 2, true);
      const rate = view.getUint32(body + 4, true);
      const bits = view.getUint16(body + 14, true);
      formatOk = format === 1 && channels === 1 && rate === dictationSampleRate && bits === 16;
      if (!formatOk) return { ok: false, problem: "wrong_format" };
    } else if (ascii(bytes, offset, "data")) {
      if (formatOk !== true) return { ok: false, problem: "not_wav" };
      const available = bytes.byteLength - body;
      if (size > available) return { ok: false, problem: "not_wav" };
      if (size < minDataBytes) return { ok: false, problem: "too_short" };
      return { ok: true };
    }
    offset = body + size + (size % 2);
  }
  return { ok: false, problem: "not_wav" };
}
