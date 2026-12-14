// Read a fixed sentence of our own copy aloud with an on-device voice only.
// Some browsers offer cloud voices that send the text to the browser vendor,
// so only voices with `localService` are used, and nothing is spoken when the
// device has none (callers hide the "Hear it" button). Never pass the child's
// own words here: this is for the app's own prompts. The read-aloud AI
// feature (SS-34, AI Gateway) is separate.

function synth(): SpeechSynthesis | null {
  return typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;
}

/** The first on-device voice for the page's language (or any on-device voice), or null. */
export function localVoice(): SpeechSynthesisVoice | null {
  const s = synth();
  if (s === null) return null;
  const local = s.getVoices().filter((v) => v.localService);
  const lang = typeof document !== "undefined" ? document.documentElement.lang || "en" : "en";
  return local.find((v) => v.lang.toLowerCase().startsWith(lang.toLowerCase().slice(0, 2))) ?? local[0] ?? null;
}

/** Speak `text` with an on-device voice. Returns false (and says nothing) when there is none. */
export function speakLocally(text: string): boolean {
  const s = synth();
  const voice = localVoice();
  if (s === null || voice === null || typeof SpeechSynthesisUtterance === "undefined") return false;
  s.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  utterance.rate = 0.9;
  s.speak(utterance);
  return true;
}
