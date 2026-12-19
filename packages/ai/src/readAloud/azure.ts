import type { AiOutputContent } from "../hooks";

// The Azure AI Speech adapter for read-back (SS-78): real-time text-to-speech
// only.
//
// API: Azure AI Speech's text-to-speech REST API,
//   POST {tts endpoint}/cognitiveservices/v1
// with an SSML body (`application/ssml+xml`) and the audio format in the
// `X-Microsoft-OutputFormat` header (providers.ts). The answer is the audio.
// This is the real-time synthesis API: Microsoft's documentation says the
// text is processed to make the audio and neither is kept. The batch
// synthesis API (`texttospeech/batchsyntheses`), the Long Audio API and
// custom neural voice keep text or audio at the vendor: this adapter never
// builds any path but the one above, and `isRealTimeSynthesisPath` refuses
// anything else before a request is made. Only a stock neural voice is used:
// no custom voice, no deployment ID, no logging option.
//
// Only the request and the reading live here; the call goes through the one
// AI client and AI Gateway, never straight to Azure. The resource's endpoint
// and key live in the gateway's custom provider (BYOK), never in this repo.

/** The one path we call: real-time synthesis. */
export const azureSynthesisPath = "cognitiveservices/v1";

/** A stock US English neural voice. Never a custom or cloned voice. */
export const azureSynthesisVoice = "en-US-JennyNeural";

/** What the per-book AI-use log names as the model: the real-time synthesis API and the voice. */
export const azureSynthesisModel = `realtime-tts-${azureSynthesisVoice}`;

/** The audio we ask for (providers.ts sends the matching header) and accept back. */
export const readAloudAudioType = "audio/mpeg";

/** The longest text read aloud in one call: a page's own text limit. */
export const maxReadAloudTextLength = 2000;

/**
 * The largest audio accepted back. 2,000 characters read slowly is a few
 * minutes at 48 kbit/s (about 1.5 MB); anything far past that isn't our page.
 */
export const maxReadAloudAudioBytes = 4 * 1024 * 1024;

/** Words in a path that mean a storing API (batch synthesis, long audio, custom voice). */
const storingPathWords = ["texttospeech", "batch", "longaudio", "voices", "endpoints", "deployments", "customvoice", "models", "datasets"];

/**
 * True only for the real-time synthesis path. Every read-back request is
 * checked with this first; the batch, long-audio and custom-voice APIs keep
 * data, so they are never allowed, whatever a caller passes.
 */
export function isRealTimeSynthesisPath(path: string): boolean {
  const lower = path.toLowerCase();
  if (storingPathWords.some((word) => lower.includes(word))) return false;
  return path === azureSynthesisPath;
}

/** XML 1.0 can't carry most control characters; drop them, and anything outside the allowed ranges. */
function isXmlChar(code: number): boolean {
  return code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || code >= 0x10000;
}

const xmlEscapes: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

/** The words as XML text: every markup character escaped, so the page's words can never be read as SSML. */
export function escapeForSsml(text: string): string {
  let out = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (!isXmlChar(code)) continue;
    out += xmlEscapes[char] ?? char;
  }
  return out;
}

/**
 * The whole request body: our fixed SSML around the page's own words and
 * nothing else. A little slower than normal speech, for young listeners.
 * The AI client refuses any SSML body that isn't exactly this for the call's
 * `childInput`, so the audio can only ever say the words that were checked.
 */
export function readAloudSsml(text: string): string {
  return `<speak version="1.0" xml:lang="en-US"><voice name="${azureSynthesisVoice}"><prosody rate="-10%">${escapeForSsml(text)}</prosody></voice></speak>`;
}

/** True for MPEG audio: an ID3 tag or an MPEG frame sync at the start. */
function looksLikeMp3(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  return bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0;
}

/**
 * Read the answer: MP3 audio of a sensible size. Anything else throws (the
 * client then fails the call: nothing is played). The audio stays in memory
 * for this request only; it is never stored.
 */
export async function readAzureSpeechAudio(response: Response): Promise<AiOutputContent> {
  const type = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (type !== readAloudAudioType) throw new TypeError("unexpected speech answer type");
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxReadAloudAudioBytes) throw new TypeError("speech answer too large");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > maxReadAloudAudioBytes) throw new TypeError("speech answer has an unexpected size");
  if (!looksLikeMp3(bytes)) throw new TypeError("speech answer is not MP3 audio");
  return { kind: "audio", bytes, contentType: readAloudAudioType };
}
