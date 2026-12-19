import { scanText } from "@storybook-studio/text-scan";
import { createLogger, type Logger } from "@storybook-studio/observability";
import type { AiClient, AiRunRequest } from "../client";
import type { AiCallContext } from "../hooks";
import type { AiOutputLabel, AiProvenance } from "../labels";
import { azureSynthesisModel, azureSynthesisPath, maxReadAloudTextLength, readAloudSsml, readAzureSpeechAudio } from "./azure";

// Read-back, "Hear my page" (SS-78; product plan §3.3b): the page's own
// words read aloud by a computer voice, so the child hears their story.
//
// It is an AI helper: the call goes through the one AI client, so the
// child's AI level (Light or Full, on the server), the `ai-helpers` and
// `ai-read-aloud` flags, the quota (2 units), moderation and the per-book
// AI-use log (feature `read_aloud`) all apply. It never changes the book, so
// it doesn't turn on the "polished with AI helpers" credit (aiCreditFeatures)
// and carries its own "Computer voice" label.
//
// Before any call, the words are checked locally with the bar AI output is
// held to (a finding at any severity): personal details never go to the
// speech vendor, and the computer voice never says a word the word list
// holds. The client's moderator checks the same words again on the way back
// (moderation/image/output.ts). When they don't pass, read-back quietly
// stands down; the story-text filter (SS-106) is what tells the family
// about personal information in a page, not this.
//
// Nothing is stored: the audio is handed back to the boundary in memory and
// played once. No R2 object, no D1 row with words or sound, no log of either.

export const readAloudProvider = "azure-speech-tts";

export interface ReadAloudInput {
  /** Built by the boundary from the verified session and D1 (`getAiLevelForPage`'s scope), never from the request. */
  readonly context: Omit<AiCallContext, "feature">;
  /** The page's own words, as saved. */
  readonly childText: string;
}

export type ReadAloudResult =
  /** The audio to play once, with its "Computer voice" label. Never stored. */
  | {
      readonly kind: "audio";
      readonly bytes: Uint8Array;
      readonly contentType: string;
      readonly label: AiOutputLabel;
      readonly provenance: AiProvenance;
    }
  /** The page has no words yet: nothing to read, so no call was made. */
  | { readonly kind: "needs_words" }
  /** Read-back stood down without a call (see above). Shown like "not available right now". */
  | { readonly kind: "stood_down" };

export interface ReadAloudDeps {
  readonly logger?: Logger;
}

/** True when the words may go to the speech vendor and be spoken: no finding at all, and short enough to check. */
function clearToSpeak(text: string): boolean {
  if (text.length > maxReadAloudTextLength) return false;
  try {
    return scanText(text).findings.length === 0;
  } catch {
    // Too long to check: don't send what we couldn't check.
    return false;
  }
}

/** The full client request for one read-back of `childText` on `context`'s page. */
export function readAloudRequest(context: AiCallContext, childText: string): AiRunRequest {
  return {
    context,
    childInput: { kind: "text", text: childText },
    provider: readAloudProvider,
    model: azureSynthesisModel,
    path: azureSynthesisPath,
    body: {},
    rawBody: { contentType: "application/ssml+xml", text: readAloudSsml(childText) },
    readOutput: readAzureSpeechAudio,
  };
}

/**
 * One "Hear my page" tap. Throws the client's typed errors (`AiRefusedError`,
 * `AiOutputBlockedError`, `AiProviderError`, `AiUseLogError`) for the
 * boundary to map to one friendly "not available right now".
 */
export async function readPageAloud(client: AiClient, input: ReadAloudInput, deps: ReadAloudDeps = {}): Promise<ReadAloudResult> {
  const log = deps.logger ?? createLogger(console, { component: "ai" });
  const childText = input.childText.trim();
  if (childText.length === 0) return { kind: "needs_words" };
  if (!clearToSpeak(childText)) {
    log.log("info", "ai.read_aloud.stood_down", { feature: "read_aloud" });
    return { kind: "stood_down" };
  }
  const out = await client.run(readAloudRequest({ ...input.context, feature: "read_aloud" }, childText));
  // Audio has no fallback: a flagged output is blocked by the client, never replaced.
  if (out.outcome !== "released" || out.content.kind !== "audio") throw new Error("read-back returned no audio");
  return { kind: "audio", bytes: out.content.bytes, contentType: out.content.contentType, label: out.label, provenance: out.provenance };
}
