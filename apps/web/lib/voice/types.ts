// What the voice typing endpoint answers (SS-72). Never a reason that tells
// a child why the server refused: one friendly "not now" for every refusal.

export type VoiceTypingResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: "unavailable" | "no_speech" | "try_again" | "signed_out" };

/** The clip the browser sends: 16 kHz mono 16-bit PCM WAV (packages/ai `checkDictationAudio`). */
export const voiceTypingContentType = "audio/wav";
