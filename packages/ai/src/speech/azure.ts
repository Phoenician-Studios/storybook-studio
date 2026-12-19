import { z } from "zod";

// The Azure AI Speech adapter (SS-72): real-time speech-to-text only.
//
// API: Azure AI Speech's REST API for short audio,
//   POST {stt endpoint}/speech/recognition/conversation/cognitiveservices/v1
//        ?language=en-US&format=simple&profanity=masked
// with the WAV clip as the body. The answer is
//   { RecognitionStatus, DisplayText?, Offset, Duration }.
// Real-time recognition keeps no audio or text at Microsoft (its data,
// privacy and security documentation for Speech to text). Batch
// transcription (`speechtotext/.../transcriptions`) stores the audio and the
// results, and Custom Speech and logging options store data too: this
// adapter never builds any path but the one above, and `isRealTimeSpeechPath`
// refuses anything else before a request is made. No logging or
// customization parameters are ever sent.
//
// Only the request and the reading live here; the call goes through AI
// Gateway (transcriber.ts), never straight to Azure. The resource's endpoint
// and key live in the gateway's custom provider (BYOK), never in this repo.

/** The one path we call: real-time recognition of short audio. */
export const azureSpeechPath = "speech/recognition/conversation/cognitiveservices/v1";

/**
 * The fixed query: US English, the plain answer, and profanity masked (the
 * vendor replaces a recognised swear word with asterisks, so a mishearing
 * can't put one in a child's page). Nothing that turns on logging.
 */
export const azureSpeechQuery: Readonly<Record<string, string>> = { language: "en-US", format: "simple", profanity: "masked" };

/** What the per-book AI-use log names as the model: the real-time recognition API, US English. */
export const azureSpeechModel = "realtime-stt-en-US";

/** Words in a path that mean a storing API (batch transcription, Custom Speech, endpoints with logging). */
const storingPathWords = ["speechtotext", "transcriptions", "batch", "datasets", "models", "endpoints", "evaluations"];

/**
 * True only for the real-time recognition path. Every speech request is
 * checked with this first; the batch and Custom Speech APIs store data, so
 * they are never allowed, whatever a caller passes.
 */
export function isRealTimeSpeechPath(path: string): boolean {
  const lower = path.toLowerCase();
  if (storingPathWords.some((word) => lower.includes(word))) return false;
  return path === azureSpeechPath;
}

/** True only for exactly our query: no logging, no extra parameters. */
export function isRealTimeSpeechQuery(query: Readonly<Record<string, string>>): boolean {
  const keys = Object.keys(query).sort();
  const expected = Object.keys(azureSpeechQuery).sort();
  return keys.length === expected.length && keys.every((k, i) => k === expected[i] && query[k] === azureSpeechQuery[k]);
}

const answerSchema = z.object({
  RecognitionStatus: z.string().max(64),
  DisplayText: z.string().max(4000).optional(),
});

/** What the vendor heard: words, or no speech it could recognise. */
export type AzureTranscript = { readonly kind: "text"; readonly text: string } | { readonly kind: "no_speech" };

/** Statuses that mean the clip had nothing the vendor could turn into words. */
const noSpeechStatuses = new Set(["NoMatch", "InitialSilenceTimeout", "BabbleTimeout"]);

/** Read the answer. An unreadable answer or an error status throws. */
export async function readAzureTranscript(response: Response): Promise<AzureTranscript> {
  const parsed = answerSchema.safeParse(await response.json());
  if (!parsed.success) throw new TypeError("unreadable speech answer");
  const { RecognitionStatus: status, DisplayText: text } = parsed.data;
  if (noSpeechStatuses.has(status)) return { kind: "no_speech" };
  if (status !== "Success") throw new TypeError("speech recognition failed");
  const words = (text ?? "").trim();
  return words === "" ? { kind: "no_speech" } : { kind: "text", text: words };
}
