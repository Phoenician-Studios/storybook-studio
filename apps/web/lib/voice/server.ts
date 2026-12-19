import { serverSpeechToText, type SpeechToText } from "@storybook-studio/ai";
import { createFlagEvaluatorFromEnv, flagshipProviderFromEnv } from "@storybook-studio/flags";
import { getBindings } from "@/lib/bindings";
import { serverLog } from "@/lib/log";

// Voice typing for one request (SS-72). Built like image moderation
// (lib/moderation/server.ts): the gateway settings and the Flagship flags.
// The vendor (Azure AI Speech's real-time speech-to-text, behind AI Gateway)
// needs signed terms in packages/ai `vendorTerms` and the environment's
// AI_ENABLED_PROVIDERS, and the `voice-to-text` flag on for the family. None
// of that is in place yet, so voice typing is off everywhere and no audio is
// sent anywhere. Not the AI client: voice typing isn't an AI helper (user
// decision 2026-12-19), so the AI level and AI quota don't apply.

export async function speechToTextFor(): Promise<SpeechToText> {
  const { aiSettings, flagSettings } = await getBindings();
  return serverSpeechToText({
    env: aiSettings,
    flags: await createFlagEvaluatorFromEnv(flagSettings, flagshipProviderFromEnv(flagSettings)),
    logger: serverLog,
  });
}

/** Whether voice typing is on for this family (the book's family). Any failure: off. */
export async function voiceTypingOpen(familyId: string): Promise<boolean> {
  try {
    return await (await speechToTextFor()).enabledFor(familyId);
  } catch {
    return false;
  }
}
