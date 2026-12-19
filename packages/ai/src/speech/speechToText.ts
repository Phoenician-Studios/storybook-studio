import type { FlagEvaluator, FlagKey } from "@storybook-studio/flags";
import { createLogger, errorName, type Logger } from "@storybook-studio/observability";
import { checkDictationAudio, type DictationAudioProblem } from "./audio";
import type { SpeechTranscriber } from "./transcriber";

// Voice typing (SS-72): one dictated clip in, the words out. In order:
//
//   1. a transcriber must be wired: Azure AI Speech on the allowlist with
//      signed terms (transcriber.ts). None is today, so: `unavailable`;
//   2. the `voice-to-text` flag must be on for the family. Off (or a flag
//      that can't be evaluated) is `unavailable`;
//   3. the clip must be 16 kHz mono 16-bit PCM WAV, a quarter second to 60
//      seconds (audio.ts): else `rejected`;
//   4. the vendor's real-time recognition: the words, or `no_speech`. A
//      call that fails is `unavailable`.
//
// It is an input aid, not an AI helper (user decision 2026-12-19, option
// 2a): the child's AI level and the `ai-helpers` kill switch don't apply.
// The boundary checks consent (VPC and `voice_input`, `page.dictate`)
// before it calls this, and logs the use per book after.
//
// Nothing is stored: the clip and the words exist only in this request. Logs
// carry the outcome and a reason code only: never audio, words, a size, an
// ID or the family's flag key.

export const voiceToTextFlag: FlagKey = "voice-to-text";

/** The longest transcript handed back: the page's own text limit. */
export const maxTranscriptLength = 2000;

export type SpeechToTextResult =
  | { readonly outcome: "text"; readonly text: string; readonly provider: string; readonly model: string }
  // The vendor heard the clip but found no words: still logged per book by the boundary.
  | { readonly outcome: "no_speech"; readonly provider: string; readonly model: string }
  | { readonly outcome: "rejected"; readonly reason: DictationAudioProblem }
  | { readonly outcome: "unavailable"; readonly reason: "not_configured" | "flag_off" | "vendor_failed" };

export interface SpeechToText {
  /** True when voice typing is on for this family: a signed vendor is wired and the flag is on. Any failure: false. */
  enabledFor(familyId: string): Promise<boolean>;
  transcribe(wav: Uint8Array<ArrayBuffer>, familyId: string): Promise<SpeechToTextResult>;
}

export interface SpeechToTextDeps {
  /** From `createGatewaySpeechTranscriber`. Null (no signed vendor): voice typing is off. */
  readonly transcriber: SpeechTranscriber | null;
  /** Null (no flag configuration): voice typing is off. */
  readonly flags: FlagEvaluator | null;
  readonly logger?: Logger;
}

/** Voice typing when nothing is configured: always off. */
export const unavailableSpeechToText: SpeechToText = {
  enabledFor: async () => false,
  transcribe: async () => ({ outcome: "unavailable", reason: "not_configured" }),
};

export function createSpeechToText(deps: SpeechToTextDeps): SpeechToText {
  const log = deps.logger ?? createLogger(console, { component: "voice-to-text" });

  async function flagOn(familyId: string): Promise<boolean> {
    if (deps.flags === null) return false;
    try {
      return await deps.flags.isEnabled(voiceToTextFlag, familyId);
    } catch (error) {
      log.log("warn", "voice_to_text.flag_failed", { error: errorName(error) });
      return false;
    }
  }

  return {
    async enabledFor(familyId) {
      return deps.transcriber !== null && (await flagOn(familyId));
    },

    async transcribe(wav, familyId) {
      const transcriber = deps.transcriber;
      if (transcriber === null) return { outcome: "unavailable", reason: "not_configured" };
      if (!(await flagOn(familyId))) return { outcome: "unavailable", reason: "flag_off" };
      const check = checkDictationAudio(wav);
      if (!check.ok) {
        log.log("info", "voice_to_text.rejected", { reason: check.problem });
        return { outcome: "rejected", reason: check.problem };
      }
      try {
        const heard = await transcriber.transcribe(wav);
        if (heard.kind === "no_speech") return { outcome: "no_speech", provider: transcriber.provider, model: transcriber.model };
        return { outcome: "text", text: heard.text.slice(0, maxTranscriptLength), provider: transcriber.provider, model: transcriber.model };
      } catch (error) {
        log.log("warn", "voice_to_text.unavailable", { reason: "vendor_failed", error: errorName(error) });
        return { outcome: "unavailable", reason: "vendor_failed" };
      }
    },
  };
}
